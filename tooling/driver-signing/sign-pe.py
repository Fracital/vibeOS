#!/usr/bin/env python3
"""Minimal Authenticode PE32 signer and verifier for Windows kernel drivers (.sys).

Produces a Microsoft Authenticode WIN_CERTIFICATE table containing a DER-encoded
PKCS#7 SignedData structure with SpcIndirectDataContent (1.3.6.1.4.1.311.2.1.4)
and SpcPeImageData (1.3.6.1.4.1.311.2.1.15), recomputes the PE CheckSum header,
and supports independent verification of signed PE32 binaries.

Defaults to SHA-1 because Windows XP SP3 natively verifies SHA-1 Authenticode
signatures without post-SP3 hotfixes.
"""

import argparse
import hashlib
import struct
import sys
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

# Authenticode and PKCS#7 OIDs
OID_DATA = "1.2.840.113549.1.7.1"
OID_SIGNED_DATA = "1.2.840.113549.1.7.2"
OID_CONTENT_TYPE = "1.2.840.113549.1.9.3"
OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4"
OID_RSA_ENCRYPTION = "1.2.840.113549.1.1.1"
OID_SHA1 = "1.3.14.3.2.26"
OID_SHA256 = "2.16.840.1.101.3.4.2.1"
OID_SPC_INDIRECT_DATA = "1.3.6.1.4.1.311.2.1.4"
OID_SPC_SP_OPUS_INFO = "1.3.6.1.4.1.311.2.1.12"
OID_SPC_PE_IMAGE_DATA = "1.3.6.1.4.1.311.2.1.15"

HASH_SPECS = {
    "sha1": (OID_SHA1, hashlib.sha1, hashes.SHA1),
    "sha256": (OID_SHA256, hashlib.sha256, hashes.SHA256),
}

WIN_CERT_REVISION_2_0 = 0x0200
WIN_CERT_TYPE_PKCS_SIGNED_DATA = 0x0002


# --- Minimal DER encoder/decoder ---

def _der_len(n: int) -> bytes:
    if n < 0x80:
        return bytes([n])
    b = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(b)]) + b


def der_tlv(tag: int, body: bytes) -> bytes:
    return bytes([tag]) + _der_len(len(body)) + body


def der_seq(*items: bytes) -> bytes:
    return der_tlv(0x30, b"".join(items))


def der_set(*items: bytes) -> bytes:
    # DER SET OF requires elements sorted lexicographically by encoded bytes.
    return der_tlv(0x31, b"".join(sorted(items)))


def der_ctx(num: int, body: bytes, constructed: bool = True) -> bytes:
    tag = (0xA0 if constructed else 0x80) | num
    return der_tlv(tag, body)


def der_int(val: int) -> bytes:
    if val == 0:
        return der_tlv(0x02, b"\x00")
    length = (val.bit_length() + 8) // 8
    return der_tlv(0x02, val.to_bytes(length, "big", signed=False))


def der_bytes(data: bytes) -> bytes:
    return der_tlv(0x04, data)


def der_null() -> bytes:
    return b"\x05\x00"


def der_bitstring(data: bytes, unused_bits: int = 0) -> bytes:
    return der_tlv(0x03, bytes([unused_bits]) + data)


def der_oid(oid_str: str) -> bytes:
    parts = [int(p) for p in oid_str.split(".")]
    out = bytearray([40 * parts[0] + parts[1]])
    for p in parts[2:]:
        if p == 0:
            out.append(0)
            continue
        enc = []
        while p > 0:
            enc.append(p & 0x7F)
            p >>= 7
        enc.reverse()
        for i in range(len(enc) - 1):
            enc[i] |= 0x80
        out.extend(enc)
    return der_tlv(0x06, bytes(out))


def der_alg_id(oid_str: str, with_null: bool = True) -> bytes:
    if with_null:
        return der_seq(der_oid(oid_str), der_null())
    return der_seq(der_oid(oid_str))


def parse_der(buf: bytes, offset: int = 0):
    if offset >= len(buf):
        raise ValueError("Unexpected end of DER data")
    tag = buf[offset]
    pos = offset + 1
    first = buf[pos]
    pos += 1
    if first < 0x80:
        length = first
    else:
        nbytes = first & 0x7F
        length = int.from_bytes(buf[pos : pos + nbytes], "big")
        pos += nbytes
    end = pos + length
    if end > len(buf):
        raise ValueError("DER length exceeds buffer")
    return tag, pos, end, buf[pos:end]


def parse_der_children(buf: bytes, start: int, end: int):
    children = []
    pos = start
    while pos < end:
        tag, vstart, vend, val = parse_der(buf, pos)
        children.append((tag, pos, vstart, vend, val))
        pos = vend
    return children


def decode_oid(raw: bytes) -> str:
    if not raw:
        return ""
    first = raw[0]
    parts = [first // 40, first % 40]
    val = 0
    for b in raw[1:]:
        val = (val << 7) | (b & 0x7F)
        if (b & 0x80) == 0:
            parts.append(val)
            val = 0
    return ".".join(str(p) for p in parts)


# --- PE32 Authenticode helpers ---

def parse_pe_offsets(data: bytes):
    if data[:2] != b"MZ":
        raise ValueError("Not a PE file (missing MZ signature)")
    pe_off = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe_off : pe_off + 4] != b"PE\x00\x00":
        raise ValueError("Not a PE file (missing PE signature)")
    opt_off = pe_off + 24
    magic = struct.unpack_from("<H", data, opt_off)[0]
    if magic != 0x010B:
        raise ValueError(f"Only PE32 (0x010B) is supported, got 0x{magic:04X}")
    checksum_off = opt_off + 64
    num_rva_sizes = struct.unpack_from("<I", data, opt_off + 92)[0]
    if num_rva_sizes < 5:
        raise ValueError("PE optional header does not contain Security Directory (index 4)")
    sec_dir_off = opt_off + 96 + 4 * 8
    size_of_headers = struct.unpack_from("<I", data, opt_off + 60)[0]
    return pe_off, opt_off, checksum_off, sec_dir_off, size_of_headers


def compute_pe_checksum(data: bytes, checksum_off: int) -> int:
    total = 0
    n = len(data)
    limit = n & ~1
    for i in range(0, limit, 2):
        if checksum_off <= i < checksum_off + 4:
            continue
        total += data[i] | (data[i + 1] << 8)
        total = (total & 0xFFFF) + (total >> 16)
    if n & 1:
        total += data[n - 1]
        total = (total & 0xFFFF) + (total >> 16)
    total = (total & 0xFFFF) + (total >> 16)
    return (total + n) & 0xFFFFFFFF


def compute_authenticode_hash(data: bytes, hash_ctor) -> bytes:
    _, _, checksum_off, sec_dir_off, _ = parse_pe_offsets(data)
    sec_va, sec_size = struct.unpack_from("<II", data, sec_dir_off)
    if sec_va != 0 and sec_size != 0:
        hash_end = sec_va
    else:
        hash_end = len(data)

    h = hash_ctor()
    # 1. From start to CheckSum (skip 4 bytes)
    h.update(data[0:checksum_off])
    # 2. After CheckSum to Security DataDirectory entry (skip 8 bytes)
    h.update(data[checksum_off + 4 : sec_dir_off])
    # 3. After Security DataDirectory entry to start of certificate table (or EOF)
    h.update(data[sec_dir_off + 8 : hash_end])
    return h.digest()


def build_pkcs7_authenticode(
    pe_digest: bytes,
    cert: x509.Certificate,
    private_key,
    hash_name: str,
    description: str,
) -> bytes:
    oid_hash, hash_ctor, crypto_hash_cls = HASH_SPECS[hash_name]

    # SpcPeImageData: flags = 0 (includeResources=0), file = obsolete empty link
    spc_pe_image_data = der_seq(
        der_bitstring(b"", 0),
        der_ctx(0, der_ctx(2, der_ctx(0, b"", constructed=False), constructed=True), constructed=True),
    )
    spc_attr_type_and_value = der_seq(
        der_oid(OID_SPC_PE_IMAGE_DATA),
        spc_pe_image_data,
    )
    digest_info = der_seq(
        der_alg_id(oid_hash, with_null=True),
        der_bytes(pe_digest),
    )
    # SpcIndirectDataContent (content inside encapsulatedContentInfo [0] EXPLICIT)
    spc_indirect_data_inner = der_seq(
        spc_attr_type_and_value,
        digest_info,
    )

    # RFC 2315 / Authenticode: messageDigest hashes the DER *value* bytes of SpcIndirectDataContent
    # (excluding its outer SEQUENCE tag and length).
    _, vstart, vend, _ = parse_der(spc_indirect_data_inner, 0)
    content_hash = hash_ctor(spc_indirect_data_inner[vstart:vend]).digest()

    # SpcSpOpusInfo (optional program name attribute)
    opus_info = der_seq(
        der_ctx(0, der_ctx(0, description.encode("utf-16-be"), constructed=False), constructed=True)
    )

    attr_content_type = der_seq(
        der_oid(OID_CONTENT_TYPE),
        der_set(der_oid(OID_SPC_INDIRECT_DATA)),
    )
    attr_opus = der_seq(
        der_oid(OID_SPC_SP_OPUS_INFO),
        der_set(opus_info),
    )
    attr_message_digest = der_seq(
        der_oid(OID_MESSAGE_DIGEST),
        der_set(der_bytes(content_hash)),
    )

    signed_attrs_set = der_set(attr_content_type, attr_opus, attr_message_digest)
    # For SignerInfo, authenticatedAttributes is encoded as [0] IMPLICIT SET OF Attribute.
    _, sa_vstart, sa_vend, _ = parse_der(signed_attrs_set, 0)
    signed_attrs_field = der_ctx(0, signed_attrs_set[sa_vstart:sa_vend], constructed=True)

    # Sign the DER SET OF Attribute bytes with RSA PKCS#1 v1.5
    signature = private_key.sign(
        signed_attrs_set,
        padding.PKCS1v15(),
        crypto_hash_cls(),
    )

    cert_der = cert.public_bytes(serialization.Encoding.DER)
    issuer_der = cert.issuer.public_bytes()
    serial_der = der_int(cert.serial_number)

    signer_info = der_seq(
        der_int(1),
        der_seq(issuer_der, serial_der),
        der_alg_id(oid_hash, with_null=True),
        signed_attrs_field,
        der_alg_id(OID_RSA_ENCRYPTION, with_null=True),
        der_bytes(signature),
    )

    encap_content_info = der_seq(
        der_oid(OID_SPC_INDIRECT_DATA),
        der_ctx(0, spc_indirect_data_inner, constructed=True),
    )

    signed_data = der_seq(
        der_int(1),
        der_set(der_alg_id(oid_hash, with_null=True)),
        encap_content_info,
        der_ctx(0, cert_der, constructed=True),
        der_set(signer_info),
    )

    return der_seq(
        der_oid(OID_SIGNED_DATA),
        der_ctx(0, signed_data, constructed=True),
    )


def sign_pe_file(pe_path: Path, key_path: Path, cer_path: Path, hash_name: str, description: str):
    data = bytearray(pe_path.read_bytes())
    _, _, checksum_off, sec_dir_off, _ = parse_pe_offsets(data)

    # Strip any existing signature table first so re-signing is idempotent.
    old_va, old_size = struct.unpack_from("<II", data, sec_dir_off)
    if old_va != 0 and old_size != 0 and old_va + old_size == len(data):
        del data[old_va:]
        struct.pack_into("<II", data, sec_dir_off, 0, 0)

    # Align PE end to 8 bytes before appending WIN_CERTIFICATE.
    pad_len = (8 - (len(data) % 8)) % 8
    if pad_len:
        data.extend(b"\x00" * pad_len)

    pe_digest = compute_authenticode_hash(bytes(data), HASH_SPECS[hash_name][1])
    cert = x509.load_der_x509_certificate(cer_path.read_bytes())
    private_key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)

    pkcs7_der = build_pkcs7_authenticode(pe_digest, cert, private_key, hash_name, description)

    # Build WIN_CERTIFICATE (padded to 8-byte boundary)
    win_cert_hdr = struct.pack("<IHH", 8 + len(pkcs7_der), WIN_CERT_REVISION_2_0, WIN_CERT_TYPE_PKCS_SIGNED_DATA)
    win_cert = bytearray(win_cert_hdr + pkcs7_der)
    cert_pad = (8 - (len(win_cert) % 8)) % 8
    if cert_pad:
        win_cert.extend(b"\x00" * cert_pad)
        struct.pack_into("<I", win_cert, 0, len(win_cert))

    sec_va = len(data)
    sec_size = len(win_cert)
    data.extend(win_cert)

    # Update IMAGE_DIRECTORY_ENTRY_SECURITY and PE CheckSum.
    struct.pack_into("<II", data, sec_dir_off, sec_va, sec_size)
    checksum = compute_pe_checksum(bytes(data), checksum_off)
    struct.pack_into("<I", data, checksum_off, checksum)

    pe_path.write_bytes(data)
    print(f"Signed {pe_path} ({hash_name.upper()}): sec_va=0x{sec_va:X}, sec_size={sec_size}, checksum=0x{checksum:08X}")
    print(f"  PE Authenticode digest: {pe_digest.hex()}")


def verify_pe_file(pe_path: Path, expected_cert_path: Path | None = None) -> bool:
    data = pe_path.read_bytes()
    _, _, checksum_off, sec_dir_off, _ = parse_pe_offsets(data)

    stored_cs = struct.unpack_from("<I", data, checksum_off)[0]
    calc_cs = compute_pe_checksum(data, checksum_off)
    if stored_cs != calc_cs:
        print(f"FAIL: {pe_path}: PE CheckSum mismatch (stored=0x{stored_cs:08X}, calc=0x{calc_cs:08X})")
        return False

    sec_va, sec_size = struct.unpack_from("<II", data, sec_dir_off)
    if sec_va == 0 or sec_size < 8:
        print(f"FAIL: {pe_path}: No WIN_CERTIFICATE security directory present")
        return False

    dw_len, w_rev, w_type = struct.unpack_from("<IHH", data, sec_va)
    if w_rev != WIN_CERT_REVISION_2_0 or w_type != WIN_CERT_TYPE_PKCS_SIGNED_DATA:
        print(f"FAIL: {pe_path}: Unexpected WIN_CERTIFICATE rev=0x{w_rev:04X} type=0x{w_type:04X}")
        return False

    pkcs7 = data[sec_va + 8 : sec_va + dw_len]

    # Parse ContentInfo -> SignedData
    _, ci_s, ci_e, _ = parse_der(pkcs7, 0)
    ci_children = parse_der_children(pkcs7, ci_s, ci_e)
    if decode_oid(ci_children[0][4]) != OID_SIGNED_DATA:
        print(f"FAIL: {pe_path}: PKCS#7 ContentInfo is not SignedData")
        return False

    _, sd_s, sd_e, _ = parse_der(pkcs7, ci_children[1][2])
    sd_children = parse_der_children(pkcs7, sd_s, sd_e)

    # Encapsulated ContentInfo (index 2)
    ec_children = parse_der_children(pkcs7, sd_children[2][2], sd_children[2][3])
    if decode_oid(ec_children[0][4]) != OID_SPC_INDIRECT_DATA:
        print(f"FAIL: {pe_path}: Inner content is not SpcIndirectDataContent")
        return False
    _, spc_s, spc_e, _ = parse_der(pkcs7, ec_children[1][2])
    spc_children = parse_der_children(pkcs7, spc_s, spc_e)
    di_children = parse_der_children(pkcs7, spc_children[1][2], spc_children[1][3])
    alg_children = parse_der_children(pkcs7, di_children[0][2], di_children[0][3])
    digest_oid = decode_oid(alg_children[0][4])
    embedded_pe_digest = di_children[1][4]

    hash_name = next((k for k, v in HASH_SPECS.items() if v[0] == digest_oid), None)
    if hash_name is None:
        print(f"FAIL: {pe_path}: Unsupported digest OID {digest_oid}")
        return False
    _, hash_ctor, crypto_hash_cls = HASH_SPECS[hash_name]

    actual_pe_digest = compute_authenticode_hash(data, hash_ctor)
    if actual_pe_digest != embedded_pe_digest:
        print(f"FAIL: {pe_path}: PE Authenticode digest mismatch")
        print(f"  expected: {embedded_pe_digest.hex()}")
        print(f"  actual:   {actual_pe_digest.hex()}")
        return False

    # Embedded certificate ([0] IMPLICIT at index 3)
    cert_bytes = sd_children[3][4]
    cert = x509.load_der_x509_certificate(cert_bytes)

    # SignerInfo (last child: SET OF SignerInfo)
    si_set_children = parse_der_children(pkcs7, sd_children[-1][2], sd_children[-1][3])
    si_children = parse_der_children(pkcs7, si_set_children[0][2], si_set_children[0][3])

    # Authenticated attributes ([0] IMPLICIT at index 3)
    auth_attrs_node = si_children[3]
    auth_attrs_raw_set = der_tlv(0x31, auth_attrs_node[4])
    signature = si_children[5][4]

    # Verify messageDigest attribute matches hash of SpcIndirectDataContent value bytes
    expected_md = hash_ctor(pkcs7[spc_s:spc_e]).digest()
    found_md = None
    for attr in parse_der_children(pkcs7, auth_attrs_node[2], auth_attrs_node[3]):
        a_ch = parse_der_children(pkcs7, attr[2], attr[3])
        if decode_oid(a_ch[0][4]) == OID_MESSAGE_DIGEST:
            val_ch = parse_der_children(pkcs7, a_ch[1][2], a_ch[1][3])
            found_md = val_ch[0][4]
    if found_md != expected_md:
        print(f"FAIL: {pe_path}: SignerInfo messageDigest mismatch")
        return False

    # Verify RSA signature over DER SET OF authenticated attributes
    cert.public_key().verify(signature, auth_attrs_raw_set, padding.PKCS1v15(), crypto_hash_cls())

    sha1_fp = cert.fingerprint(hashes.SHA1()).hex().upper()
    sha256_fp = cert.fingerprint(hashes.SHA256()).hex().upper()

    if expected_cert_path is not None:
        expected_cert = x509.load_der_x509_certificate(expected_cert_path.read_bytes())
        exp_sha1 = expected_cert.fingerprint(hashes.SHA1()).hex().upper()
        exp_sha256 = expected_cert.fingerprint(hashes.SHA256()).hex().upper()
        if sha256_fp != exp_sha256 or sha1_fp != exp_sha1:
            print(f"FAIL: {pe_path}: Signer certificate does not match expected cert {expected_cert_path}")
            print(f"  expected SHA-256: {exp_sha256}")
            print(f"  actual   SHA-256: {sha256_fp}")
            return False
        # Also verify the embedded cert itself is signed by the expected cert's key
        expected_cert.public_key().verify(
            cert.signature,
            cert.tbs_certificate_bytes,
            padding.PKCS1v15(),
            cert.signature_hash_algorithm,
        )

    print(f"VALID: {pe_path}")
    print(f"  Hash algorithm: {hash_name.upper()} ({digest_oid})")
    print(f"  PE CheckSum:    0x{stored_cs:08X} (matches)")
    print(f"  PE Digest:      {actual_pe_digest.hex()} (matches)")
    print(f"  Signer Subject: {cert.subject.rfc4514_string()}")
    print(f"  Cert SHA-1 FP:  {sha1_fp}")
    print(f"  Cert SHA-256:   {sha256_fp}")
    if expected_cert_path is not None:
        print(f"  Expected cert:  {expected_cert_path} (MATCHED)")
    print(f"  Valid window:   {cert.not_valid_before_utc.date()} to {cert.not_valid_after_utc.date()}")
    print(f"  Signature:      RSA PKCS#1 v1.5 VERIFIED")
    return True


def main():
    parser = argparse.ArgumentParser(description="Authenticode PE32 signer and verifier")
    parser.add_argument("pe", type=Path, help="Target PE32/.sys file")
    parser.add_argument("--key", type=Path, help="PEM private key path")
    parser.add_argument("--cert", type=Path, help="DER public certificate (.cer) path")
    parser.add_argument("--hash", choices=["sha1", "sha256"], default="sha1", help="Digest algorithm (default: sha1 for XP SP3)")
    parser.add_argument("--desc", default="vibeOS Kernel Driver", help="SpcSpOpusInfo description")
    parser.add_argument("--verify", action="store_true", help="Verify an existing signature instead of signing")
    parser.add_argument("--expected-cert", type=Path, help="Pin verification to this expected DER public certificate (.cer)")
    args = parser.parse_args()

    if args.verify:
        ok = verify_pe_file(args.pe, expected_cert_path=args.expected_cert)
        sys.exit(0 if ok else 1)

    if not args.key or not args.cert:
        parser.error("--key and --cert are required when signing")

    sign_pe_file(args.pe, args.key, args.cert, args.hash, args.desc)


if __name__ == "__main__":
    main()
