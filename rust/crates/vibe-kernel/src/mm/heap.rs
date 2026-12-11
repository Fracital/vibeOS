//! Kernel heap: a first-fit free list over pages mapped at HEAP_BASE. Free blocks are kept
//! sorted by address and merged with their neighbours on free. The heap grows by mapping
//! more frames when no block fits.

use super::paging::{self, HEAP_BASE, W};
use super::phys;
use crate::sync::IrqLock;
use core::alloc::{GlobalAlloc, Layout};
use core::ptr::null_mut;

const INITIAL: u64 = 4 << 20;
const MAX: u64 = 1 << 30;
const MIN_BLOCK: usize = 16;

#[repr(C)]
struct Node {
    size: usize,
    next: *mut Node,
}

struct Heap {
    head: *mut Node,
    top: u64,
    used: usize,
}
unsafe impl Send for Heap {}

pub struct KernelHeap(IrqLock<Heap>);

#[global_allocator]
pub static HEAP: KernelHeap = KernelHeap(IrqLock::new(Heap { head: null_mut(), top: HEAP_BASE, used: 0 }));

fn align_up(v: usize, a: usize) -> usize {
    (v + a - 1) & !(a - 1)
}

impl Heap {
    unsafe fn add_free(&mut self, addr: usize, size: usize) {
        let mut prev: *mut Node = null_mut();
        let mut cur = self.head;
        while !cur.is_null() && (cur as usize) < addr {
            prev = cur;
            cur = (*cur).next;
        }
        let node = addr as *mut Node;
        (*node).size = size;
        (*node).next = cur;
        if !cur.is_null() && addr + size == cur as usize {
            (*node).size += (*cur).size;
            (*node).next = (*cur).next;
        }
        if prev.is_null() {
            self.head = node;
        } else if prev as usize + (*prev).size == addr {
            (*prev).size += (*node).size;
            (*prev).next = (*node).next;
        } else {
            (*prev).next = node;
        }
    }

    fn grow(&mut self, bytes: u64) -> bool {
        let bytes = (bytes + 0xFFFF) & !0xFFFF;
        if self.top + bytes > HEAP_BASE + MAX {
            return false;
        }
        let start = self.top;
        let mut v = start;
        while v < start + bytes {
            let Some(f) = phys::alloc() else { return false };
            paging::map_4k(paging::kernel_pml4(), v, f, W | paging::nx());
            v += 4096;
        }
        self.top = v;
        unsafe { self.add_free(start as usize, (v - start) as usize) };
        true
    }

    unsafe fn alloc(&mut self, layout: Layout) -> *mut u8 {
        let size = align_up(layout.size().max(MIN_BLOCK), MIN_BLOCK);
        let align = layout.align().max(MIN_BLOCK);
        let mut prev: *mut Node = null_mut();
        let mut cur = self.head;
        while !cur.is_null() {
            let start = cur as usize;
            let bsize = (*cur).size;
            let mut a = align_up(start, align);
            // a front gap too small to hold a free node cannot be split off
            if a != start && a - start < MIN_BLOCK {
                a = align_up(start + MIN_BLOCK, align);
            }
            if a + size <= start + bsize {
                let next = (*cur).next;
                if prev.is_null() {
                    self.head = next;
                } else {
                    (*prev).next = next;
                }
                let back = start + bsize - (a + size);
                let size = if back < MIN_BLOCK { size + back } else { size };
                if a != start {
                    self.add_free(start, a - start);
                }
                if back >= MIN_BLOCK {
                    self.add_free(a + size, back);
                }
                self.used += size;
                return a as *mut u8;
            }
            prev = cur;
            cur = (*cur).next;
        }
        null_mut()
    }
}

unsafe impl GlobalAlloc for KernelHeap {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let mut h = self.0.lock();
        let p = h.alloc(layout);
        if !p.is_null() {
            return p;
        }
        let want = (layout.size() + layout.align()) as u64 * 2;
        if !h.grow(want.max(1 << 20)) {
            return null_mut();
        }
        h.alloc(layout)
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        let mut h = self.0.lock();
        let size = align_up(layout.size().max(MIN_BLOCK), MIN_BLOCK);
        // the allocator may have handed out a slightly larger block (an unsplittable tail);
        // that tail is lost until a neighbour merges, which keeps dealloc simple
        h.used -= size;
        h.add_free(ptr as usize, size);
    }
}

pub fn init() {
    let mut h = HEAP.0.lock();
    assert!(h.grow(INITIAL), "cannot map the initial heap");
}

pub struct HeapStats {
    pub mapped: u64,
    pub used: usize,
    pub free: usize,
    pub blocks: usize,
}

pub fn stats() -> HeapStats {
    let h = HEAP.0.lock();
    let mut free = 0;
    let mut blocks = 0;
    let mut cur = h.head;
    while !cur.is_null() {
        unsafe {
            free += (*cur).size;
            cur = (*cur).next;
        }
        blocks += 1;
    }
    HeapStats { mapped: h.top - HEAP_BASE, used: h.used, free, blocks }
}
