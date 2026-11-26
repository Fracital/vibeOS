# Block devices port status

Base: 0dea1dc. Owner: block-devices. No push. Native Linux oracle: util-linux 2.41.5 (devbox).

## Plan and resource estimates

1. Session-owned block registry, fixed-size byte-addressed image backing (OPFS or user-selected file), bounded partition views, read-only enforcement, mount lifecycle and generated /sys/block, /proc/partitions and /proc/mounts. Small Node tests and tsc: <0.1 G disk, <1 G RAM, 1 minute. No actual host disk writes.
2. Kernel seam: block stat/open/pread/pwrite/fsync/close, dynamic pseudo-files, mounted filesystem routing and command IPC. Native-port-plan owns kernel/worker hooks. Publish exact API and errno conventions before integrating. Filesystem and udisks2 consumers use the same registry, not independent mock devices.
3. Fetch util-linux 2.41.5 official release, verify checksum and preserve read-only source. Estimate 0.2 G disk, 0.2 G RAM, 2 minutes. Translate in order: misc-utils/lsblk.c, misc-utils/blkid.c, disk-utils/fdisk.c, disk-utils/sfdisk.c, sys-utils/losetup.c, sys-utils/mount.c, sys-utils/umount.c, then required libsmartcols/libblkid/libfdisk/libmount helpers as separate source modules. Register /usr/bin files via shared exec ABI. Compare stdout/stderr/status/terminal interaction to native C locale oracle on disposable images only. Estimate 0.5 G disk, 2 G RAM, 20+ minutes across incremental tests; no claim of parity until tested.
4. Browser capability measurement in isolated localhost origin, Chromium and Firefox, no USB bypass or raw host writes. Estimate 0.1 G disk, 3 G RAM, 3 minutes; ask coordinator before slot browser. File-picker UI requires user gesture; real hardware tests require explicitly selected hardware and cannot be inferred from feature detection. WebUSB protected mass-storage interface class 0x08 cannot be claimed. OPFS and user-approved ordinary disk images are the supported route.
5. Integration and exact RGBA at 1x/2x against private reference, both engines. Estimate 3 G disk, 5 G RAM, 10 minutes; ask coordinator before slot build/browser. Filesystem drivers and GNOME Disks/udisks2 are separately owned by linux-filesystems and port-gnome-disks.

## Progress

- Worktree created. No implementation or parity claimed yet.

### Registry and browser probe

- Upstream util-linux 2.41.5: https://www.kernel.org/pub/linux/utils/util-linux/v2.41/util-linux-2.41.5.tar.xz
- SHA256 f586e35d320ff537aab3ffeca37e9ecd482ccbe013590db4429a414d8aa6a728, matched kernel.org sha256sums.asc listing. Shared read-only extracted source 90 MiB; archive 9.1 MiB. Seven command source files total 10,714 lines, excluding supporting libraries.
- Implemented BlockRegistry, bounded block and partition views, exclusive attach/detach/partition lifecycle, open leases, mount driver registration, mount records, change notification, /sys/block and /proc text generation, FileSystemFileHandle and read-only Blob image adapters. Kernel injection not yet wired; no command registered or filesystem driver shipped.
- Linux devt scheme uses loop major 7, minor loop index, and partition major 259 with deterministic session-local minor; not claiming exact host allocation.
- Browser probe 2026-11-26, localhost fresh profiles (coordinator go mcp-20261126T014521-fd876a):
  - Headless Chromium 159.0.0.0: secure context, open/save picker APIs, navigator.usb, OPFS write/read pass, zero previously authorized USB devices.
  - Headless Firefox 153.0: secure context, OPFS write/read pass, no open/save picker API and no navigator.usb. Read-only File input is an alternative for selected image files.
  - No USB chooser called, no permission prompt accepted, no physical devices accessed. Actual mass-storage claim behavior not experimentally tested because no authorized test hardware. Chromium protects USB class 0x08; never bypass.
- Strict isolated tsc passed; Node tests passed 3/3 (offset/EOF/partition bounds, read-only/mount lifecycle, detach/open race). Browser probe script retained for repeatability. Scratch profiles removed by script; 120 KiB of compiled test scratch freed.
- Next: agree kernel provider/driver routing ABI with native-port-plan; implement the partition table probe and lsblk source translation, then remaining commands. No RGBA or Linux command parity claimed.

### Partition probe

- Translated read-only GPT header/entry CRC validation, backup fallback, PMBR, DOS primary and EBR logical traversal from libblkid/src/partitions/gpt.c and dos.c; separate source modules and LGPL notice/license.
- Native sfdisk 2.41.5 creates only disposable regular 32 MiB images, no raw disks or kernel partition ioctls. Differential tests compare GPT and DOS type, disk ID, partition number, start, length, type and applicable flags/name/UUID; corrupt primary GPT recovers from backup, corrupt both reports PMBR. Node suite 5/5.
- Not yet complete: nested DOS subtypes, full filesystem false-positive detection via libblkid superblock probes, non-DOS/GPT table types, partition table writes, exact command formatting. Defensive 16 MiB GPT entry array limit; block registry supports at most 255 partition numbers per loop. Extended container exposed as a small non-overlapping device; probe retains full size.
- Scratch regular images and compile output removed (about 184 KiB allocated, plus sparse logical image size).

### lsblk translation checkpoint

- Source-derived column enum and metadata, C-locale size formatting, initial getopt and output paths from util-linux 2.41.5 misc-utils/lsblk.c; separate lib/strutils.ts helper. GPL notice/license retained.
- Ten byte-for-byte native comparisons (table, raw, pairs, JSON, bytes, paths and selected columns) using read-only native loop metadata as fixture inputs, plus a separate partition and invalid-device test. No host block nodes opened.
- Not yet complete: remaining column providers, libsmartcols features and formatting, complete options/help, filesystem probing and command registration. Unsupported options fail explicitly; not a full lsblk port.

### Consumer ABI (native-port-plan, linux-filesystems, port-gnome-disks)

- One session BlockRegistry instance, injected into native/Dusk VFS and udisks2. BlockDevice.info is immutable. BlockDevice.read(offset,length) returns bytes (short EOF), write(offset,bytes) is bounded, flush() persists. Offsets and sizes are bytes and safe integers. Errors are guest FsError with negative Linux errno and string code.
- Raw open must use registry.acquire(path,{readOnly?,exclusive?}) and release at fd close after outstanding I/O drains. Maintenance (including read-only fsck) must use registry.acquireExclusive(path,readOnly=false); release in finally, flush on successful mutating operation. Overlapping parent/child leases and active mounts yield EBUSY; separate nonoverlapping partitions can be used independently. Bare registry.get() is trusted internal metadata/probe access only, not a guest handle. Backing alias identity across separately opened handles is not yet enforced.
- probePartitionTable(device) returns type/id and partition geometry in bytes, GPT UUID/name/type/flags, DOS type/flags. rescanPartitions(registry,path) takes exclusive read lease and updates the device views. setPartitions(path,specs) only changes the registry; it does not write a partition table. On-disk partition mutation is still pending and must NOT be simulated via setPartitions.
- registerDriver({type,mount(device,options)}) returns a driver filesystem object with close(). registry.mount(source,target,type,options) and unmount(target) take exclusive overlapping device access; validate target existence/type and caller permissions in the VFS before invoking. acquireMount(absolutePath) returns undefined for non-mounted paths or {mount,relativePath,release}; hold lease during every operation and for lifetime of each fd. Longest mount wins; nested mounts and open handles block unmount. Mounted driver operations beyond close are pending the filesystem/kernel common typed interface; do not cast to a pretend driver or silently fall back to underlying storage.
- mkfs/fsck implementation and dispatch owned by linux-filesystems: please publish a common maintenance dispatcher with filesystem type, argv, leased BlockDevice and actual process IO (not host paths); udisks2 should call that service, with supported types derived from registered implementations. No maintenance hook is registered here until the provider exists.
- Native-port-plan owns actual stat (S_IFBLK, Linux encoded rdev), fd reads/writes/seek/sync, permission checks, caller-scoped guest file backing, dynamic proc/sys, mounted path dispatch, and authorized worker IPC. No host FS.
- Tests: strict isolated tsc and Node 9/9, including overlapping leases, released lease EBADF, readonly maintenance EROFS, mounted-path resolution and nested/active handle EBUSY. The bare backing can still be changed outside this registry; the browser cannot prevent external file modifications.

### blkid/ext superblock checkpoint

- Source translation of libblkid superblocks/ext.c: ext2/ext3/ext4/ext4dev/jbd classification, CRC32C verification and repeat read, UUID/label/version/geometry tags. probeFilesystem(device,low=true) is the common detection hook; only ext family supported here, no assumption that a null result means an unformatted disk.
- misc-utils/blkid.c initial command translation: low-level and uncached image/device probing, full/value/device/export/JSON formats, partition table tags, match-tag and initial lookup paths. lsblk now reads FSTYPE, FSVER, LABEL, UUID from shared probe. No host paths opened by runtime.
- 21 byte-for-byte comparisons of stdout/stderr/status against native blkid on disposable ext2/3/4 images, including low-level probing, JSON, labels with spaces, selected tags, and ext4 CRC rejection. No device node opened. Still pending: other superblock types, cache/udev/topology/hints, offset/size, complete option semantics, ambivalent signatures, partition entry tags, command registration.

### Partition mutation hook

- writePartitionTable(registry,path,{type:'gpt'|'dos',id:string,partitions:readonly ProbedPartition[]}) is explicit full-table mutation for UDisks2/fdisk/sfdisk. Caller must authorize destructive table replacement and provide the full table. Holds exclusive whole-device lease; validates bounds, IDs, type, overlap, numbering, flags before writes. Returns the rescanned table and updates device views. GPT uses standard 128-entry layout, primary/backup CRCs, UEFI write order and PMBR; DOS supports four primary partitions and CHS encoding. Retains first-sector boot bits.
- Existing type conversion, extended/logical DOS writes, hybrid MBR and nonstandard GPT layout mutation explicitly ENOSYS. Does not wipe filesystem signatures or format filesystems. No transactional rollback on I/O failure; invalidate stale partition views and require an explicit rescan. Not complete libfdisk.
- Native sfdisk byte comparison on empty disposable 32 MiB GPT and DOS images: front 34 sectors and last 33 sectors match exactly. Tests also cover busy leases, overlapping spec rejection without writes, deleting a partition, and stale view invalidation after backing failure.

### Command registration and consumer providers (2026-11-26)

- Local command modules implement initial paths in disk-utils/fdisk.c, disk-utils/sfdisk.c, sys-utils/losetup.c, sys-utils/mount.c, sys-utils/umount.c and libfdisk/script.c, with upstream source tables and licenses. The seven command names register through block.command.ts and the shared userland registry, not a shell-specific command map. fdisk interactive editing, sfdisk implicit allocation and nonstandard/extended writes, losetup list formatting and other options, libmount policy/option semantics, and additional lsblk/blkid options remain incomplete. Unsupported actions fail explicitly.
- Guest-file backing opens a fixed-size regular file using its actual caller, retains a file handle until detach, loops partial writes, flushes, and refuses duplicate backing identity. Session singleton exported by sessionRegistry.ts. The kernel owner must ensure lifetime of the retained handle across process exit and prevent unsafe concurrent backing changes; current Dusk smoke verifies basic attach and detach.
- createBlockProviders(registry) implements inspect, rescan, createPartition, deletePartition, updatePartition on real probed metadata and on-disk writes. Combined create/format rejected before mutation; mount, format, check and repair remain kernel/filesystem service responsibilities. sfdisk validates dry-run using the same write path without writes, rejects empty scripts, and guards stale read-modify-write operations under the exclusive lease.
- libblkid exfat.c port validates boot-region checksum and geometry, walks root directory FAT chain for label, and produces serial/version/block-size/volume-size tags. Five exact native blkid output comparisons plus checksum rejection on disposable 32 MiB native mkfs.exfat image.
- Tests: prior 12 plus command/native comparisons, guest handle and mount failure, UDisks provider mutation/dry-run, exFAT; 18 total cases. No host device writes. Full visual and live integration evidence recorded separately below.

### 2026-11-26 second continuation (local commits authorized)

- Added FAT12/16/32 probes from util-linux 2.41.5 libblkid vfat.c; native mkfs.fat fixture outputs match on all 15 tested invocations. Added bounded low-level blkid -O/-S, type and usage filters including inverted filters, with 12 native comparisons. Added losetup default listing, JSON/raw/selected columns, size limit, partscan and reference metadata, association offset filtering. Unavailable backing device/inode fields are null, not fabricated. Full strict TypeScript compile and Node suite: 21/21 tests.
- Private integration: detached base dfa92d5; held-16-v2 SHA256 3d063076d821d0326c05d556b179ac4f3970b420e71b82bf2b35d529e93be5bb; coreutils 03596eb userland registry; appfinder appTree/appCommands/appAssets/guestExec and guestVfs hook (held16 exclusive-open semantics retained); block-devices 677d35d. Kernel bootstrap injects sessionBlockRegistry before installGuestVfs, initializes shared registry after job control, installs app tree with userlandCommandFiles(programs) and no unrelated application packages. No changes to owners' branches. Private existing native/C-kernel artifacts copied, Dusk staged; protected full build and typecheck passed. Latest FAT/blkid/losetup changes tested separately, not part of this browser candidate.
- Live command smoke in Chromium and Firefox: all seven /usr/bin --version paths, guest image creation, losetup attach, lsblk JSON, Dusk fd write + fsync + backing readback ABCD, proc/sys device metadata and detach pass. Native busybox dd is not configured. Native head -c 4 /dev/loop0 fails ENOENT in both engines, wait status 256. NativeBlock unit tests 2/2 pass. Source/artifact mismatch: held16 vibeos-kfd.js setup has devices parameter, forwards proc.kfs.devices and intercepts loop lookup; staged busybox.js SHA256 5bbd59376c5067ef20c23b9521f755741cba8979038f238eb648917bf5dd269d still has four-argument setup and omits devices. Native app relink required, outside approved resource scope. Relayed to lil xan. No mounted filesystem routing consumer exists in held16; fail closed pending kernel and filesystem owners.
- Final RGBA on candidate 677d35d, ref-aefc3ef, viewport 1280x800 CSS, no masks: Chromium 1x 155433/1024000 (24 terminal, 155409 outside); Chromium 2x 695627/4096000 (81 terminal, 695546 outside); Firefox 1x 155529/1024000 (22 terminal, 155507 outside); Firefox 2x 599188/4096000 (81 terminal, 599107 outside). Geometry [0,47,413,247] identical. Chromium strict focus + settle passed both; Firefox document.hasFocus false both despite matching active window and consecutive identical app crops, diagnostic only. None exact. Artifacts in ignored .parity/block-integration-20261126, harness tooling/block-browser-parity.mjs. Shared native/UI composition is not a block-only delta, so these counts do not attribute all mismatches to this lane.
- Remaining: native generated glue relink and live native block access; mounted filesystem path routing and real driver integration; full util-linux source/option parity (including interactive fdisk and nonstandard/extended table writes); exact RGBA. No claim of completion.

### Interactive fdisk checkpoint

The registered fdisk single-device path now streams the upstream menu prompt
and handles print, delete, add primary partition, known type change, empty
standard GPT/DOS label creation, explicit write and quit. Edits are staged
in memory; quit/EOF discard them. Write checks the original device identity
and table under the exclusive maintenance lease. Unknown/unported commands
abort rather than interpreting subsequent input as a write command.
The delete-and-quit transcript matches native fdisk exactly on the test
fixture; additional tests verify chunked input, no writes on EOF/unsupported
commands, and real GPT partition creation/deletion. This is not full fdisk
interactive/option parity (expert commands, readline, full help and menu
formatting, extended partitions, conversion, signature wiping and complete
allocation behavior are not ported). This checkpoint has not been rebuilt
or browser-smoked; the recorded comparison candidate is still 677d35d.

### sfdisk default allocation checkpoint

Source-derived alignment and free-range paths from libfdisk/src/alignment.c,
gpt.c and dos.c now accept common comma-separated scripts and named fields
with omitted start/size, binary K/M/G suffixes and size=+. GPT chooses its
largest free range, DOS searches in sector order for a suitable range.
Ten native sfdisk geometry/type comparisons across GPT and DOS match on
32 MiB disposable images (random UUIDs deliberately excluded). Strict
TypeScript and 23/23 regression tests pass. Relative resize/reposition,
nonstandard geometry, other size syntaxes and extended/logical writes still
need upstream paths. Not in the held17 browser build at 1f6c84d.

### Held-17 native ABI relink verification (2026-11-26)

Private candidate at lane 1f6c84d, detached kernel dfa92d5 + cumulative
held-17-device-abi SHA256 a73e3610d31af0da35d2d27992feb8fe16c11ae6af56628baf9325d82415e5ec,
coreutils 03596eb and app-tree bootstrap as above. Both freshly relinked
BusyBox files from c-kernel-005765/.parity/vibeos-session-wasm/www were
staged together. Raw SHA256:
- busybox.js ccf8060476e35c18f9219458459a70e66d9c59f530e747b6e63cc3eb75358cc3
- busybox.wasm 7c63caa7404ad3794217c4df085f055f62fa5f2ab3ab31d0244cc017c9fba2b0

Full tsc, Astro, build, protection, immutable/native manifest gates PASS.
Separate private C probe linked against the held17 runtime objects, added to
the test-only native manifest/program table, and protected using the
generated Emscripten literal-pool policy; full gates also PASS. Probe was
not deployed or committed. NativeBlock and device glue unit tests 3/3.

Actual live Chromium/Firefox 1x, all seven /usr/bin --version commands,
losetup, lsblk, proc/sys and Dusk FD roundtrip PASS. Native BusyBox
head -c 4 /dev/loop0 returns ABCD; plain stat reports block special file,
Device type 7,0, mode 0660. Private C executable via kernel.spawnCapture
returns stat mode=60660 rdev=1792 size=0, BLKGETSIZE64=1048576,
BLKSSZGET=512, BLKROGET=0. C read/seek/write/fsync/close PASS,
Dusk readback WXYZ at offset 512, detach PASS. All assertions true and
exit 0 in both browsers. Initial harness incorrectly requested stat -c
(unconfigured BusyBox option) and page resolver lacked probe descriptor;
corrected invocation uses plain stat and actual kernel capture. Relay
mcp-20261126T120634-837fed confirmed by lil xan to native-port-plan-2.
Old native ENOENT is resolved. Native mounted filesystem routing is still
absent; no mount success claim.

Evidence: ignored .parity/block-held17-20261126. Original four-cell
unmasked viewport comparison of the non-probe protected candidate:
Chromium 1x 178834/1024000 and 2x 695627/4096000, strict gates pass;
Firefox 1x 155529/1024000 and 2x 599188/4096000, document focus false
on ref/candidate so diagnostic. Terminal geometry [0,47,413,247] equal.
No exact RGBA match. Latest sfdisk commit 58c82bb unit-tested, not in
this candidate. Full utility and mounted-filesystem parity remain open.

Isolated Firefox focus retries: initial xfwm4/Xvfb runs obtained document
focus but reset the viewport, invalidating both comparisons. Reapplying
viewport and enforcing requested dimensions/DPR produced strict reference
settle at both scales, but candidate 1x timed out (124) and 2x was stopped
at the approved resource deadline (143). No new valid Firefox comparison;
original diagnostic counts retained. Logs in focus-retry/. The committed
harness rejects nonexact RGBA or failed focus/viewport gates and checks
native head/stat. Private builds and test-only probe removed after testing
(1085087744 bytes measured in the detached integration worktree); evidence
retained only. Full utility ports, mount routing and exact visual parity
remain incomplete.
