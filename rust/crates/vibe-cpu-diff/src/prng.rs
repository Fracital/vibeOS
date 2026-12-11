//! Deterministic generators. `mulberry_fill` must stay byte-identical to `mulberryFill` in
//! src/dos/cpuDiffHarness.ts: both sides rebuild page contents from a 32-bit seed.

pub fn mulberry_fill(seed: u32, out: &mut [u8]) {
    let mut a = seed;
    for chunk in out.chunks_mut(4) {
        a = a.wrapping_add(0x6D2B_79F5);
        let mut t = a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        let v = t ^ (t >> 14);
        let b = v.to_le_bytes();
        chunk.copy_from_slice(&b[..chunk.len()]);
    }
}

/// splitmix64, used for case generation (never crosses the process boundary).
#[derive(Clone)]
pub struct Rng(pub u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(seed ^ 0x9E37_79B9_7F4A_7C15)
    }

    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    pub fn below(&mut self, n: u64) -> u64 {
        if n == 0 { 0 } else { self.next() % n }
    }

    pub fn chance(&mut self, num: u64, den: u64) -> bool {
        self.below(den) < num
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len() as u64) as usize]
    }

    pub fn byte(&mut self) -> u8 {
        self.next() as u8
    }
}

pub fn page_seed(case_seed: u32, page: u64) -> u32 {
    let mut r = Rng::new(((case_seed as u64) << 32) ^ page);
    r.next() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mulberry_matches_harness() {
        // first word of mulberryFill(1) in cpuDiffHarness.ts
        let mut b = [0u8; 8];
        mulberry_fill(1, &mut b);
        let mut js = 1u32.wrapping_add(0x6D2B_79F5);
        let mut t = js;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        js = t ^ (t >> 14);
        assert_eq!(u32::from_le_bytes([b[0], b[1], b[2], b[3]]), js);
    }
}
