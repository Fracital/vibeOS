#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KEYS_DIR="${SCRIPT_DIR}/keys"
KEY_PATH="${KEYS_DIR}/vibeos-codesign.key"
PEM_PATH="${KEYS_DIR}/vibeos-codesign.pem"
CER_PATH="${SCRIPT_DIR}/vibeos-codesign.cer"
EXT_PATH="${KEYS_DIR}/codesign.cnf"

mkdir -p "${KEYS_DIR}"
chmod 700 "${KEYS_DIR}"

if [[ -f "${KEY_PATH}" && -f "${CER_PATH}" && "${1:-}" != "--force" ]]; then
    echo "Existing code-signing certificate found at ${CER_PATH}"
    exit 0
fi

cat > "${EXT_PATH}" <<'EOF'
[ req ]
distinguished_name = dn
x509_extensions = v3_codesign
prompt = no

[ dn ]
CN = vibeOS Driver Signing CA
O = vibeOS Project
OU = Kernel Driver Engineering

[ v3_codesign ]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, digitalSignature, keyCertSign, cRLSign
extendedKeyUsage = codeSigning
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always,issuer
EOF

# Generate RSA-2048 private key (private material stays in gitignored keys/).
# Uses SHA-1 for Windows XP SP3 native Authenticode compatibility.
openssl req -x509 -newkey rsa:2048 -nodes \
    -sha1 \
    -days 3650 \
    -config "${EXT_PATH}" \
    -keyout "${KEY_PATH}" \
    -out "${PEM_PATH}"

chmod 600 "${KEY_PATH}"

# Export public certificate in DER (.cer) format for Windows XP certmgr.exe import.
openssl x509 -in "${PEM_PATH}" -outform DER -out "${CER_PATH}"

echo "Generated code-signing key (gitignored): ${KEY_PATH}"
echo "Generated public certificate (.cer):     ${CER_PATH}"
openssl x509 -in "${CER_PATH}" -inform DER -noout -subject -dates -fingerprint -sha1
