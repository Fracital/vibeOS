//! Freestanding zero-import Rust/WASM port of Windows XP Hearts (`mshearts.exe`)
//! (`WINDOWS/system32/mshearts.exe`, 126,976 bytes, PE32 i386,
//! SHA-256 `df1f92fa1102e7956867a47f27c76f2ca404a354a01387b7165745e9c41f0d7e`).
//!
//! Core Hearts rules:
//! - Card encoding: `0..52` (`suit = card / 13` where `0=C, 1=D, 2=S, 3=H`; `rank = card % 13` where `0=2..12=A`)
//! - Pass direction rotation by hand index: Left (`0`), Right (`1`), Across (`2`), Hold (`3`)
//! - Trick winner evaluation (`trick_winner(lead_seat, cards[4])`)
//! - Card point value (`1` for Hearts, `13` for Queen of Spades `S/10 = 36`, `0` otherwise)
//! - Round scoring with **Shoot the Moon** (if one player takes all `26` points: they get `0`, others get `+26`)
//! - Legal move check (`is_legal_play`: must follow suit if held, no points on first trick unless forced,
//!   cannot lead hearts until broken unless only hearts held)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const MSHEARTS_VERSION: u32 = 1;
pub const SUIT_CLUBS: u8 = 0;
pub const SUIT_DIAMONDS: u8 = 1;
pub const SUIT_SPADES: u8 = 2;
pub const SUIT_HEARTS: u8 = 3;
pub const CARD_TWO_CLUBS: u8 = 0; // suit 0, rank 0
pub const CARD_QUEEN_SPADES: u8 = 36; // suit 2 (26) + rank 10 (Q)

#[inline] pub fn card_suit(c: u8) -> u8 { c / 13 }
#[inline] pub fn card_rank(c: u8) -> u8 { c % 13 } // 0=2..12=A

#[inline]
pub fn card_points(c: u8) -> u8 {
    if c == CARD_QUEEN_SPADES { 13 }
    else if card_suit(c) == SUIT_HEARTS { 1 }
    else { 0 }
}

/// Pass direction by hand number: 0=Left, 1=Right, 2=Across, 3=Hold (no pass).
#[inline]
pub fn pass_direction(hand_index: u32) -> u32 {
    hand_index % 4
}

/// Returns the winning seat (`0..4`) of a 4-card trick.
pub fn trick_winner(lead_seat: u8, cards: [u8; 4]) -> u8 {
    let lead_suit = card_suit(cards[0]);
    let mut best_idx = 0usize;
    let mut best_rank = card_rank(cards[0]);
    for i in 1..4 {
        let s = card_suit(cards[i]);
        let r = card_rank(cards[i]);
        if s == lead_suit && r > best_rank {
            best_rank = r;
            best_idx = i;
        }
    }
    (lead_seat.wrapping_add(best_idx as u8)) % 4
}

/// Applies Shoot-the-Moon adjustment to round points summing to 26.
pub fn score_round(taken: [u8; 4]) -> [u8; 4] {
    for i in 0..4 {
        if taken[i] == 26 {
            let mut out = [26u8; 4];
            out[i] = 0;
            return out;
        }
    }
    taken
}

/// Validates a Hearts play given the player's hand bitmask (`u64`, bits `0..52`).
pub fn is_legal_play(
    hand_mask: u64,
    card: u8,
    lead_suit: i32, // -1 if leading this trick
    hearts_broken: bool,
    is_first_trick: bool,
) -> bool {
    if card >= 52 || (hand_mask & (1u64 << card)) == 0 {
        return false;
    }
    if is_first_trick && lead_suit < 0 {
        if (hand_mask & (1u64 << CARD_TWO_CLUBS)) != 0 {
            return card == CARD_TWO_CLUBS;
        }
    }
    let suit = card_suit(card);
    if lead_suit >= 0 {
        let ls = lead_suit as u8;
        let suit_mask = 0x1FFF_u64 << (ls * 13);
        let has_lead = (hand_mask & suit_mask) != 0;
        if has_lead {
            return suit == ls;
        }
        if is_first_trick && card_points(card) > 0 {
            let only_points = (0..52u8).all(|c| {
                (hand_mask & (1u64 << c)) == 0 || card_points(c) > 0
            });
            return only_points;
        }
        return true;
    }
    if suit == SUIT_HEARTS && !hearts_broken {
        let hearts_mask = 0x1FFF_u64 << (SUIT_HEARTS * 13);
        let non_hearts = hand_mask & !hearts_mask;
        return non_hearts == 0;
    }
    true
}

#[unsafe(no_mangle)] pub extern "C" fn mshearts_version() -> u32 { MSHEARTS_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn mshearts_card_points(card: u32) -> u32 { card_points(card as u8) as u32 }
#[unsafe(no_mangle)] pub extern "C" fn mshearts_pass_direction(hand_index: u32) -> u32 { pass_direction(hand_index) }
#[unsafe(no_mangle)] pub extern "C" fn mshearts_trick_winner(lead_seat: u32, c0: u32, c1: u32, c2: u32, c3: u32) -> u32 {
    trick_winner(lead_seat as u8, [c0 as u8, c1 as u8, c2 as u8, c3 as u8]) as u32
}
/// Returns packed 4 bytes `[s0, s1, s2, s3]` in little-endian u32.
#[unsafe(no_mangle)] pub extern "C" fn mshearts_score_round(p0: u32, p1: u32, p2: u32, p3: u32) -> u32 {
    let s = score_round([p0 as u8, p1 as u8, p2 as u8, p3 as u8]);
    (s[0] as u32) | ((s[1] as u32) << 8) | ((s[2] as u32) << 16) | ((s[3] as u32) << 24)
}
#[unsafe(no_mangle)] pub extern "C" fn mshearts_is_legal_play(
    hand_mask: u64, card: u32, lead_suit: i32, hearts_broken: u32, is_first_trick: u32,
) -> u32 {
    if is_legal_play(hand_mask, card as u8, lead_suit, hearts_broken != 0, is_first_trick != 0) { 1 } else { 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hearts_rules_and_moon() {
        assert_eq!(card_points(CARD_QUEEN_SPADES), 13);
        assert_eq!(card_points(39), 1);
        assert_eq!(card_points(0), 0);
        assert_eq!(trick_winner(1, [2, 12, 39, 5]), 2);
        assert_eq!(score_round([0, 26, 0, 0]), [26, 0, 26, 26]);
        assert_eq!(score_round([10, 5, 11, 0]), [10, 5, 11, 0]);
        assert!(is_legal_play((1 << 0) | (1 << 5), 0, -1, false, true));
        assert!(!is_legal_play((1 << 0) | (1 << 5), 5, -1, false, true));
    }
}
