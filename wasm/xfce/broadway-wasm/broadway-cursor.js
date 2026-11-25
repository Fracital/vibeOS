// vibeOS Broadway cursor op. The full desktop wraps cmdSetCursor to apply
// its selected Xcursor theme. Standalone Broadway pages use CSS fallbacks.
function cmdSetCursor(id, kind, width, height, xhot, yhot, scale, data) {
    var surface = surfaces[id];
    if (!surface) return;
    if (kind === 0) {
        var name = new TextDecoder().decode(data);
        var aliases = {xterm: 'text', hand2: 'pointer', hand1: 'pointer', left_ptr: 'default',
                       watch: 'wait', fleur: 'move', sb_h_double_arrow: 'ew-resize',
                       sb_v_double_arrow: 'ns-resize'};
        var css = Object.prototype.hasOwnProperty.call(aliases, name) ? aliases[name] : name;
        var names = /^(auto|default|none|context-menu|help|pointer|progress|wait|cell|crosshair|text|vertical-text|alias|copy|move|no-drop|not-allowed|grab|grabbing|all-scroll|col-resize|row-resize|[nesw]{1,4}-resize|zoom-in|zoom-out)$/;
        surface.canvas.style.cursor = names.test(css) && CSS.supports('cursor', css) ? css : 'default';
    } else if (kind === 1 && width && height && width <= 128 && height <= 128 &&
               data.length === width * height * 4 && scale >= 1 && scale <= 4 &&
               xhot < width && yhot < height) {
        var canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
        var png = canvas.toDataURL('image/png');
        var url = 'url("' + png + '")';
        var logicalWidth = Math.max(1, Math.round(width / scale));
        var logicalHeight = Math.max(1, Math.round(height / scale));
        var x = Math.min(logicalWidth - 1, Math.round(xhot / scale));
        var y = Math.min(logicalHeight - 1, Math.round(yhot / scale));
        var hotspot = ' ' + x + ' ' + y + ', default';
        var scaled = 'image-set(' + url + ' ' + scale + 'x)' + hotspot;
        if (scale === 1)
            surface.canvas.style.cursor = url + hotspot;
        else if (CSS.supports('cursor', scaled))
            surface.canvas.style.cursor = scaled;
        else {
            var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + logicalWidth +
                '" height="' + logicalHeight + '" viewBox="0 0 ' + width + ' ' + height +
                '"><image width="' + width + '" height="' + height + '" href="' + png + '"/></svg>';
            surface.canvas.style.cursor = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")' + hotspot;
        }
    }
}
