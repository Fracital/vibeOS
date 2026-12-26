//! INT 33h Microsoft Mouse Driver state machine for MS-DOS 6.00 (version 8.20).

pub const MOUSE_BUTTON_LEFT: u16 = 0x0001;
pub const MOUSE_BUTTON_RIGHT: u16 = 0x0002;
pub const MOUSE_BUTTON_MIDDLE: u16 = 0x0004;
pub const MOUSE_VERSION_BCD: u16 = 0x0820; // MS Mouse 8.20 (MS-DOS 6.00 era)

#[derive(Clone, Copy, Debug)]
pub struct MouseState {
    pub x: i32,
    pub y: i32,
    pub min_x: i32,
    pub max_x: i32,
    pub min_y: i32,
    pub max_y: i32,
    pub buttons: u16,
    pub cursor_hidden: i32,
    pub press_count: [u16; 3],
    pub release_count: [u16; 3],
    pub last_press_x: [i32; 3],
    pub last_press_y: [i32; 3],
    pub mickey_x: i32,
    pub mickey_y: i32,
}

impl MouseState {
    pub const fn new() -> Self {
        Self {
            x: 320,
            y: 100,
            min_x: 0,
            max_x: 639,
            min_y: 0,
            max_y: 199,
            buttons: 0,
            cursor_hidden: -1,
            press_count: [0; 3],
            release_count: [0; 3],
            last_press_x: [0; 3],
            last_press_y: [0; 3],
            mickey_x: 0,
            mickey_y: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    fn clamp_pos(&mut self) {
        if self.x < self.min_x {
            self.x = self.min_x;
        }
        if self.x > self.max_x {
            self.x = self.max_x;
        }
        if self.y < self.min_y {
            self.y = self.min_y;
        }
        if self.y > self.max_y {
            self.y = self.max_y;
        }
    }

    pub fn inject_event(&mut self, nx: i32, ny: i32, new_buttons: u16) {
        let ox = self.x;
        let oy = self.y;
        self.x = nx;
        self.y = ny;
        self.clamp_pos();
        self.mickey_x = self.mickey_x.wrapping_add(self.x - ox);
        self.mickey_y = self.mickey_y.wrapping_add(self.y - oy);
        for b in 0..3 {
            let m = 1u16 << b;
            let was = (self.buttons & m) != 0;
            let now = (new_buttons & m) != 0;
            if !was && now {
                self.press_count[b] = self.press_count[b].wrapping_add(1);
                self.last_press_x[b] = self.x;
                self.last_press_y[b] = self.y;
            } else if was && !now {
                self.release_count[b] = self.release_count[b].wrapping_add(1);
            }
        }
        self.buttons = new_buttons & 0x07;
    }

    pub fn int33(&mut self, ax: u16, bx: u16, cx: u16, dx: u16) -> (u16, u16, u16, u16) {
        match ax {
            0x0000 | 0x0021 => {
                self.reset();
                (0xFFFF, 3, cx, dx)
            }
            0x0001 => {
                if self.cursor_hidden < 0 {
                    self.cursor_hidden += 1;
                }
                (ax, bx, cx, dx)
            }
            0x0002 => {
                self.cursor_hidden -= 1;
                (ax, bx, cx, dx)
            }
            0x0003 => (ax, self.buttons, self.x as u16, self.y as u16),
            0x0004 => {
                self.x = cx as i16 as i32;
                self.y = dx as i16 as i32;
                self.clamp_pos();
                (ax, bx, self.x as u16, self.y as u16)
            }
            0x0005 => {
                let idx = (bx as usize).min(2);
                let cnt = self.press_count[idx];
                self.press_count[idx] = 0;
                (
                    self.buttons,
                    cnt,
                    self.last_press_x[idx] as u16,
                    self.last_press_y[idx] as u16,
                )
            }
            0x0007 => {
                let a = cx as i16 as i32;
                let b = dx as i16 as i32;
                self.min_x = a.min(b);
                self.max_x = a.max(b);
                self.clamp_pos();
                (ax, bx, cx, dx)
            }
            0x0008 => {
                let a = cx as i16 as i32;
                let b = dx as i16 as i32;
                self.min_y = a.min(b);
                self.max_y = a.max(b);
                self.clamp_pos();
                (ax, bx, cx, dx)
            }
            0x000B => {
                let mx = self.mickey_x as i16 as u16;
                let my = self.mickey_y as i16 as u16;
                self.mickey_x = 0;
                self.mickey_y = 0;
                (ax, bx, mx, my)
            }
            0x0024 => (ax, MOUSE_VERSION_BCD, 0x040C, dx),
            _ => (ax, bx, cx, dx),
        }
    }
}
