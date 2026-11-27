import ctypes as C, sys
from ctypes.util import find_library
x=C.CDLL(find_library('X11'))
composite=C.CDLL(find_library('Xcomposite'))
D=C.c_void_p; W=C.c_ulong; I=C.c_int; U=C.c_uint
class XImage(C.Structure):
    _fields_=[('width',I),('height',I),('xoffset',I),('format',I),('data',D),('byte_order',I),('bitmap_unit',I),('bitmap_bit_order',I),('bitmap_pad',I),('depth',I),('bytes_per_line',I),('bits_per_pixel',I),('red_mask',W),('green_mask',W),('blue_mask',W)]
def fn(lib,name,restype,*args):
    f=getattr(lib,name); f.restype=restype; f.argtypes=args; return f
d=fn(x,'XOpenDisplay',D,C.c_char_p)(None)
assert d
root=fn(x,'XDefaultRootWindow',W,D)(d)
screen=fn(x,'XDefaultScreen',I,D)(d)
width=fn(x,'XDisplayWidth',I,D,I)(d,screen)
height=fn(x,'XDisplayHeight',I,D,I)(d,screen)
atom=fn(x,'XInternAtom',W,D,C.c_char_p,I)(d,('_NET_WM_CM_S%d'%screen).encode(),1)
owner=fn(x,'XGetSelectionOwner',W,D,W)(d,atom)
assert owner,'xfwm4 compositor selection not owned'
overlay=fn(composite,'XCompositeGetOverlayWindow',W,D,W)(d,root)
assert overlay
image=fn(x,'XGetImage',C.POINTER(XImage),D,W,I,I,U,U,W,I)(d,overlay,0,0,width,height,W(-1),2)
assert image
im=image.contents
assert im.bits_per_pixel==32 and im.byte_order==0 and im.red_mask==0xff0000 and im.green_mask==0xff00 and im.blue_mask==0xff, repr((im.bits_per_pixel,im.byte_order,im.red_mask,im.green_mask,im.blue_mask))
buf=C.string_at(im.data,im.bytes_per_line*height)
out=bytearray(width*height*3)
for y in range(height):
    row=buf[y*im.bytes_per_line:y*im.bytes_per_line+width*4]
    start=y*width*3
    out[start:start+width*3:3]=row[2::4]
    out[start+1:start+width*3:3]=row[1::4]
    out[start+2:start+width*3:3]=row[0::4]
with open(sys.argv[1],'wb') as f:
    f.write(f'P6\n{width} {height}\n255\n'.encode());f.write(out)
fn(x,'XDestroyImage',I,C.POINTER(XImage))(image)
fn(composite,'XCompositeReleaseOverlayWindow',None,D,W)(d,root)
fn(x,'XCloseDisplay',I,D)(d)
print('compositor selection',hex(owner),'overlay',hex(overlay),width,height)
