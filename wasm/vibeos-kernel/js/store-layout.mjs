// The reply area kfs-worker.mjs and opfs-worker.mjs share: a header of
// int32 slots and three float64 numbers, then up to CAP bytes of data. A
// longer reply comes in pieces, each asked for with a fetch message.
export const HEADER = 64;
export const CAP = 4 * 1024 * 1024;
// int32 slots
export const STATE = 0; // 0 while the call runs, 1 when the answer is in
export const STATUS = 1; // 0 or a negative WASI errno
export const TOTAL = 2; // the reply's bytes in all
export const CHUNK = 3; // the bytes in this piece
export const HAS_BYTES = 4;
export const SEQ = 5; // the number of the call this answer is for
// float64 slots (bytes 32 to 55)
export const NUMS = 4;
