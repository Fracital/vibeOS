//! DirectDraw/Win3D surfaces, WinMM/DirectSound/WASAPI audio, Win16 NE/GRP/INI subsystem,
//! and x86/x64 HLE thunk/ABI/SEH dispatch.

pub mod audio;
pub mod ddraw;
pub mod hle;
pub mod win16;

use std::fmt;

pub type HResult = u32;
pub type RuntimeHandle = u32;

pub const S_OK: HResult = 0x0000_0000;
pub const S_FALSE: HResult = 0x0000_0001;
pub const E_NOTIMPL: HResult = 0x8000_4001;
pub const E_NOINTERFACE: HResult = 0x8000_4002;
pub const E_POINTER: HResult = 0x8000_4003;
pub const E_FAIL: HResult = 0x8000_4005;
pub const E_INVALIDARG: HResult = 0x8007_0057;
pub const E_OUTOFMEMORY: HResult = 0x8007_000E;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn from_xywh(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + width,
            bottom: y + height,
        }
    }

    pub const fn width(&self) -> i32 {
        if self.right > self.left {
            self.right - self.left
        } else {
            0
        }
    }

    pub const fn height(&self) -> i32 {
        if self.bottom > self.top {
            self.bottom - self.top
        } else {
            0
        }
    }

    pub const fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub const fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    pub fn intersect(&self, other: &Self) -> Option<Self> {
        let r = Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        };
        if r.is_empty() { None } else { Some(r) }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeError {
    InvalidParam,
    NotFound,
    OutOfMemory,
    InvalidState,
    Unsupported,
    CorruptData(&'static str),
}

impl fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidParam => write!(f, "invalid parameter"),
            Self::NotFound => write!(f, "resource not found"),
            Self::OutOfMemory => write!(f, "out of memory"),
            Self::InvalidState => write!(f, "invalid runtime state"),
            Self::Unsupported => write!(f, "unsupported operation"),
            Self::CorruptData(msg) => write!(f, "corrupt data: {msg}"),
        }
    }
}

impl std::error::Error for RuntimeError {}

pub use audio::{
    DirectSoundBuffer, MidiShortMessage, WasapiAudioClient, WaveFormat, WaveHeader, WaveOutDevice,
    WinAudioRuntime,
};
pub use ddraw::{
    DdBltFx, DdColorKey, DdDisplayMode, DdLockedRect, DdPixelFormat, DdSurface, DdSurfaceDesc,
    DdSurfaceKind, DirectDrawClipper, DirectDrawPalette, DirectDrawRuntime,
};
pub use hle::{
    CallingConvention, HleArch, HleDispatcher, HleMemory, HleSymbol, HleThunkEntry, PdataTable,
    RuntimeFunction, SehRegistration, UnwindInfoHeader, VecMemory, X64Regs, X86Regs,
};
pub use win16::{FarPtr16, GroupFile, GroupItem, IniStore, Win16Subsystem};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_geometry_and_intersection() {
        let a = Rect::from_xywh(10, 20, 100, 50);
        let b = Rect::new(50, 40, 150, 90);
        assert_eq!(a.width(), 100);
        assert_eq!(a.height(), 50);
        assert!(a.contains(10, 20));
        assert!(!a.contains(110, 20));
        assert_eq!(a.intersect(&b), Some(Rect::new(50, 40, 110, 70)));
        assert_eq!(a.intersect(&Rect::new(200, 200, 250, 250)), None);
    }
}
