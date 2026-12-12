let wasm;

let WASM_VECTOR_LEN = 0;

let cachedUint8ArrayMemory0 = null;

function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    }
}

function passStringToWasm0(arg, malloc, realloc) {

    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }

    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

let cachedDataViewMemory0 = null;

function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });

cachedTextDecoder.decode();

const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(ptr, len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

let cachedInt32ArrayMemory0 = null;

function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
}

function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

let cachedFloat32ArrayMemory0 = null;

function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}
/**
 * @param {string} code
 * @returns {number}
 */
export function lwjglKey(code) {
    const ptr0 = passStringToWasm0(code, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.lwjglKey(ptr0, len0);
    return ret;
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

function passArrayJsValueToWasm0(array, malloc) {
    const ptr = malloc(array.length * 4, 4) >>> 0;
    for (let i = 0; i < array.length; i++) {
        const add = addToExternrefTable0(array[i]);
        getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
    }
    WASM_VECTOR_LEN = array.length;
    return ptr;
}

const JavaVmFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_javavm_free(ptr >>> 0, 1));

export class JavaVm {

    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        JavaVmFinalization.unregister(this);
        return ptr;
    }

    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_javavm_free(ptr, 0);
    }
    /**
     * @returns {Float32Array}
     */
    takeAudio() {
        const ret = wasm.javavm_takeAudio(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {string[]}
     */
    takeOutput() {
        const ret = wasm.javavm_takeOutput(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @param {any} gl
     * @param {number} width
     * @param {number} height
     * @param {Function} on_frame
     */
    attachLwjgl(gl, width, height, on_frame) {
        wasm.javavm_attachLwjgl(this.__wbg_ptr, gl, width, height, on_frame);
    }
    /**
     * @param {number} rate
     */
    enableAudio(rate) {
        wasm.javavm_enableAudio(this.__wbg_ptr, rate);
    }
    /**
     * @param {string} key
     * @param {string} value
     */
    setProperty(key, value) {
        const ptr0 = passStringToWasm0(key, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(value, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        wasm.javavm_setProperty(this.__wbg_ptr, ptr0, len0, ptr1, len1);
    }
    /**
     * @param {string} path
     * @param {number} size
     */
    addLazyFile(path, size) {
        const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.javavm_addLazyFile(this.__wbg_ptr, ptr0, len0, size);
    }
    /**
     * @param {number} rate
     * @param {Function} sink
     */
    setAudioSink(rate, sink) {
        wasm.javavm_setAudioSink(this.__wbg_ptr, rate, sink);
    }
    /**
     * @returns {boolean}
     */
    closeRequested() {
        const ret = wasm.javavm_closeRequested(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @param {Function} provider
     */
    setFileProvider(provider) {
        wasm.javavm_setFileProvider(this.__wbg_ptr, provider);
    }
    /**
     * @returns {number}
     */
    instructionsExecuted() {
        const ret = wasm.javavm_instructionsExecuted(this.__wbg_ptr);
        return ret;
    }
    constructor() {
        const ret = wasm.javavm_new();
        this.__wbg_ptr = ret >>> 0;
        JavaVmFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {Uint8Array} bytes
     * @param {string} name
     */
    addJar(bytes, name) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.javavm_addJar(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Function} log
     */
    setLog(log) {
        wasm.javavm_setLog(this.__wbg_ptr, log);
    }
    /**
     * @param {string} path
     * @param {Uint8Array} bytes
     */
    addFile(path, bytes) {
        const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        wasm.javavm_addFile(this.__wbg_ptr, ptr0, len0, ptr1, len1);
    }
    /**
     * @param {string} _class
     * @param {string[]} args
     */
    runMain(_class, args) {
        const ptr0 = passStringToWasm0(_class, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(args, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.javavm_runMain(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Uint8Array} bytes
     * @returns {string}
     */
    addClass(bytes) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.javavm_addClass(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
}
if (Symbol.dispose) JavaVm.prototype[Symbol.dispose] = JavaVm.prototype.free;

const EXPECTED_RESPONSE_TYPES = new Set(['basic', 'cors', 'default']);

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);

            } catch (e) {
                const validResponse = module.ok && EXPECTED_RESPONSE_TYPES.has(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else {
                    throw e;
                }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);

    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };

        } else {
            return instance;
        }
    }
}

function __wbg_get_imports() {
    const imports = {};
    imports.wbg = {};
    imports.wbg.__wbg___wbindgen_is_null_5e69f72e906cc57c = function(arg0) {
        const ret = arg0 === null;
        return ret;
    };
    imports.wbg.__wbg___wbindgen_is_undefined_2d472862bd29a478 = function(arg0) {
        const ret = arg0 === undefined;
        return ret;
    };
    imports.wbg.__wbg___wbindgen_string_get_e4f06c90489ad01b = function(arg0, arg1) {
        const obj = arg1;
        const ret = typeof(obj) === 'string' ? obj : undefined;
        var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len1 = WASM_VECTOR_LEN;
        getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
        getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
    };
    imports.wbg.__wbg___wbindgen_throw_b855445ff6a94295 = function(arg0, arg1) {
        throw new Error(getStringFromWasm0(arg0, arg1));
    };
    imports.wbg.__wbg_activeTexture_55a61f4a206ea7a3 = function(arg0, arg1) {
        arg0.activeTexture(arg1 >>> 0);
    };
    imports.wbg.__wbg_attachShader_f8a6bf38c1a84c82 = function(arg0, arg1, arg2) {
        arg0.attachShader(arg1 >>> 0, arg2 >>> 0);
    };
    imports.wbg.__wbg_bindBuffer_a529579c51f2b179 = function(arg0, arg1, arg2) {
        arg0.bindBuffer(arg1 >>> 0, arg2 >>> 0);
    };
    imports.wbg.__wbg_bindFramebuffer_bc4f929952e43f41 = function(arg0, arg1, arg2) {
        arg0.bindFramebuffer(arg1 >>> 0, arg2 >>> 0);
    };
    imports.wbg.__wbg_bindRenderbuffer_a1eeb7d9e7d0f28a = function(arg0, arg1, arg2) {
        arg0.bindRenderbuffer(arg1 >>> 0, arg2 >>> 0);
    };
    imports.wbg.__wbg_bindTexture_e42a05bb730ec56e = function(arg0, arg1, arg2) {
        arg0.bindTexture(arg1 >>> 0, arg2 >>> 0);
    };
    imports.wbg.__wbg_blendFuncSeparate_418c68183f930c5e = function(arg0, arg1, arg2, arg3, arg4) {
        arg0.blendFuncSeparate(arg1 >>> 0, arg2 >>> 0, arg3 >>> 0, arg4 >>> 0);
    };
    imports.wbg.__wbg_bufferData_67f4c1c596be051e = function(arg0, arg1, arg2, arg3, arg4) {
        arg0.bufferData(arg1 >>> 0, getArrayU8FromWasm0(arg2, arg3), arg4 >>> 0);
    };
    imports.wbg.__wbg_call_357bb72daee10695 = function() { return handleError(function (arg0, arg1, arg2, arg3, arg4) {
        const ret = arg0.call(arg1, arg2, arg3, arg4);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_call_525440f72fbfc0ea = function() { return handleError(function (arg0, arg1, arg2) {
        const ret = arg0.call(arg1, arg2);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_call_e45d2cf9fc925fcf = function() { return handleError(function (arg0, arg1, arg2, arg3) {
        const ret = arg0.call(arg1, arg2, arg3);
        return ret;
    }, arguments) };
    imports.wbg.__wbg_checkFramebufferStatus_cda30deb733a329e = function(arg0, arg1) {
        const ret = arg0.checkFramebufferStatus(arg1 >>> 0);
        return ret;
    };
    imports.wbg.__wbg_clearColor_13a54b1b2a321ba1 = function(arg0, arg1, arg2, arg3, arg4) {
        arg0.clearColor(arg1, arg2, arg3, arg4);
    };
    imports.wbg.__wbg_clearDepth_a5671480dbb0b91e = function(arg0, arg1) {
        arg0.clearDepth(arg1);
    };
    imports.wbg.__wbg_clearStencil_55b52ee5c67c5942 = function(arg0, arg1) {
        arg0.clearStencil(arg1);
    };
    imports.wbg.__wbg_clear_dbd7b83058b63b11 = function(arg0, arg1) {
        arg0.clear(arg1 >>> 0);
    };
    imports.wbg.__wbg_colorMask_51bd716b3c386b8f = function(arg0, arg1, arg2, arg3, arg4) {
        arg0.colorMask(arg1 !== 0, arg2 !== 0, arg3 !== 0, arg4 !== 0);
    };
    imports.wbg.__wbg_compileShader_16721e4e7d2996d0 = function(arg0, arg1) {
        arg0.compileShader(arg1 >>> 0);
    };
    imports.wbg.__wbg_copyTexSubImage2D_3c60415134f1d65b = function(arg0, arg1, arg2) {
        arg0.copyTexSubImage2D(getArrayI32FromWasm0(arg1, arg2));
    };
    imports.wbg.__wbg_createBuffer_1debdf0318a5541e = function(arg0) {
        const ret = arg0.createBuffer();
        return ret;
    };
    imports.wbg.__wbg_createFramebuffer_4f240b7527ef8efb = function(arg0) {
        const ret = arg0.createFramebuffer();
        return ret;
    };
    imports.wbg.__wbg_createProgram_7f78865b9ac4612e = function(arg0) {
        const ret = arg0.createProgram();
        return ret;
    };
    imports.wbg.__wbg_createRenderbuffer_779a010000e8b081 = function(arg0) {
        const ret = arg0.createRenderbuffer();
        return ret;
    };
    imports.wbg.__wbg_createShader_c485685c8890564b = function(arg0, arg1) {
        const ret = arg0.createShader(arg1 >>> 0);
        return ret;
    };
    imports.wbg.__wbg_createTexture_9983522f81fe8290 = function(arg0) {
        const ret = arg0.createTexture();
        return ret;
    };
    imports.wbg.__wbg_cullFace_427a54bdf8c749d0 = function(arg0, arg1) {
        arg0.cullFace(arg1 >>> 0);
    };
    imports.wbg.__wbg_deleteBuffer_ef2abca237d35218 = function(arg0, arg1) {
        arg0.deleteBuffer(arg1 >>> 0);
    };
    imports.wbg.__wbg_deleteFramebuffer_30970db23eb65ea3 = function(arg0, arg1) {
        arg0.deleteFramebuffer(arg1 >>> 0);
    };
    imports.wbg.__wbg_deleteRenderbuffer_b68cb74c8c32a27c = function(arg0, arg1) {
        arg0.deleteRenderbuffer(arg1 >>> 0);
    };
    imports.wbg.__wbg_deleteTexture_dc2562398c2efde8 = function(arg0, arg1) {
        arg0.deleteTexture(arg1 >>> 0);
    };
    imports.wbg.__wbg_depthFunc_69169ae8b5018cdf = function(arg0, arg1) {
        arg0.depthFunc(arg1 >>> 0);
    };
    imports.wbg.__wbg_depthMask_70c3d79aa127cef8 = function(arg0, arg1) {
        arg0.depthMask(arg1 !== 0);
    };
    imports.wbg.__wbg_disable_b70e98ebcdbbe11d = function(arg0, arg1) {
        arg0.disable(arg1 >>> 0);
    };
    imports.wbg.__wbg_drawArrays_8ddb9cde3e61e642 = function(arg0, arg1, arg2, arg3) {
        arg0.drawArrays(arg1 >>> 0, arg2, arg3);
    };
    imports.wbg.__wbg_drawFf_67a85ee4449141c2 = function(arg0, arg1, arg2, arg3, arg4, arg5, arg6, arg7, arg8, arg9) {
        arg0.drawFf(arg1 >>> 0, getArrayF32FromWasm0(arg2, arg3), getArrayF32FromWasm0(arg4, arg5), arg6 >>> 0, getArrayF32FromWasm0(arg7, arg8), arg9 >>> 0);
    };
    imports.wbg.__wbg_enable_1597d20fb16e33f4 = function(arg0, arg1) {
        arg0.enable(arg1 >>> 0);
    };
    imports.wbg.__wbg_finish_f8ff67e5c9c6e635 = function(arg0) {
        arg0.finish();
    };
    imports.wbg.__wbg_flush_82812603b35bf7dc = function(arg0) {
        arg0.flush();
    };
    imports.wbg.__wbg_framebufferRenderbuffer_8541df72318f7a50 = function(arg0, arg1, arg2, arg3, arg4) {
        arg0.framebufferRenderbuffer(arg1 >>> 0, arg2 >>> 0, arg3 >>> 0, arg4 >>> 0);
    };
    imports.wbg.__wbg_framebufferTexture2D_f494dc5d66469f52 = function(arg0, arg1, arg2, arg3, arg4, arg5) {
        arg0.framebufferTexture2D(arg1 >>> 0, arg2 >>> 0, arg3 >>> 0, arg4 >>> 0, arg5);
    };
    imports.wbg.__wbg_generateMipmap_d5cd4271b87cf43f = function(arg0, arg1) {
        arg0.generateMipmap(arg1 >>> 0);
    };
    imports.wbg.__wbg_getError_f54822a2b6cbd78c = function(arg0) {
        const ret = arg0.getError();
        return ret;
    };
    imports.wbg.__wbg_length_40c759d395b54595 = function(arg0) {
        const ret = arg0.length;
        return ret;
    };
    imports.wbg.__wbg_length_69bca3cb64fc8748 = function(arg0) {
        const ret = arg0.length;
        return ret;
    };
    imports.wbg.__wbg_lineWidth_c4652f5d479deb87 = function(arg0, arg1) {
        arg0.lineWidth(arg1);
    };
    imports.wbg.__wbg_linkProgram_be140f19a0f13e87 = function(arg0, arg1) {
        arg0.linkProgram(arg1 >>> 0);
    };
    imports.wbg.__wbg_maxTextureSize_c669e32613a0ae4a = function(arg0) {
        const ret = arg0.maxTextureSize();
        return ret;
    };
    imports.wbg.__wbg_new_5a79be3ab53b8aa5 = function(arg0) {
        const ret = new Uint8Array(arg0);
        return ret;
    };
    imports.wbg.__wbg_new_from_slice_924249b74d07c449 = function(arg0, arg1) {
        const ret = new Float32Array(getArrayF32FromWasm0(arg0, arg1));
        return ret;
    };
    imports.wbg.__wbg_now_1e0bd1630c3a6ff4 = function() {
        const ret = Date.now();
        return ret;
    };
    imports.wbg.__wbg_now_34561c07ddb98c40 = function() {
        const ret = performance.now();
        return ret;
    };
    imports.wbg.__wbg_polygonOffset_618a515704e7e013 = function(arg0, arg1, arg2) {
        arg0.polygonOffset(arg1, arg2);
    };
    imports.wbg.__wbg_present_59ce5d8afa6dd3c3 = function(arg0, arg1, arg2) {
        arg0.present(arg1, arg2);
    };
    imports.wbg.__wbg_prototypesetcall_2a6620b6922694b2 = function(arg0, arg1, arg2) {
        Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
    };
    imports.wbg.__wbg_prototypesetcall_7a07d51bea4eb1e7 = function(arg0, arg1, arg2) {
        Int32Array.prototype.set.call(getArrayI32FromWasm0(arg0, arg1), arg2);
    };
    imports.wbg.__wbg_renderbufferStorage_e73516894a89c098 = function(arg0, arg1, arg2, arg3, arg4) {
        arg0.renderbufferStorage(arg1 >>> 0, arg2 >>> 0, arg3, arg4);
    };
    imports.wbg.__wbg_resize_ca8f867fb2f8fac7 = function(arg0, arg1, arg2) {
        arg0.resize(arg1, arg2);
    };
    imports.wbg.__wbg_scissor_6fb5dff152732e04 = function(arg0, arg1, arg2, arg3, arg4) {
        arg0.scissor(arg1, arg2, arg3, arg4);
    };
    imports.wbg.__wbg_shaderSource_40d67c37c649c560 = function(arg0, arg1, arg2, arg3) {
        arg0.shaderSource(arg1 >>> 0, getStringFromWasm0(arg2, arg3));
    };
    imports.wbg.__wbg_stencilFunc_d3c5d6b227268bdf = function(arg0, arg1, arg2, arg3) {
        arg0.stencilFunc(arg1 >>> 0, arg2, arg3 >>> 0);
    };
    imports.wbg.__wbg_stencilMask_4855667154ade5d4 = function(arg0, arg1) {
        arg0.stencilMask(arg1 >>> 0);
    };
    imports.wbg.__wbg_stencilOp_a860162d9dfbe495 = function(arg0, arg1, arg2, arg3) {
        arg0.stencilOp(arg1 >>> 0, arg2 >>> 0, arg3 >>> 0);
    };
    imports.wbg.__wbg_texImage2DView_f7d5169725b750cd = function(arg0, arg1, arg2, arg3, arg4, arg5, arg6, arg7) {
        arg0.texImage2DView(arg1 >>> 0, arg2, arg3, arg4, arg5, getArrayU8FromWasm0(arg6, arg7));
    };
    imports.wbg.__wbg_texImage2D_82d371e9c2f144bd = function(arg0, arg1, arg2, arg3, arg4, arg5, arg6, arg7) {
        let v0;
        if (arg6 !== 0) {
            v0 = getArrayU8FromWasm0(arg6, arg7).slice();
            wasm.__wbindgen_free(arg6, arg7 * 1, 1);
        }
        arg0.texImage2D(arg1 >>> 0, arg2, arg3, arg4, arg5, v0);
    };
    imports.wbg.__wbg_texParameterf_07d37f031912189e = function(arg0, arg1, arg2, arg3) {
        arg0.texParameterf(arg1 >>> 0, arg2 >>> 0, arg3);
    };
    imports.wbg.__wbg_texParameteri_8301c20a7cdf7352 = function(arg0, arg1, arg2, arg3) {
        arg0.texParameteri(arg1 >>> 0, arg2 >>> 0, arg3);
    };
    imports.wbg.__wbg_texSubImage2D_489c022c9df82db0 = function(arg0, arg1, arg2, arg3, arg4, arg5, arg6, arg7, arg8) {
        arg0.texSubImage2D(arg1 >>> 0, arg2, arg3, arg4, arg5, arg6, getArrayU8FromWasm0(arg7, arg8));
    };
    imports.wbg.__wbg_uniform1f_61f291b573a82e56 = function(arg0, arg1, arg2) {
        arg0.uniform1f(arg1 >>> 0, arg2);
    };
    imports.wbg.__wbg_uniform1i_cf965dcddae031d6 = function(arg0, arg1, arg2) {
        arg0.uniform1i(arg1 >>> 0, arg2);
    };
    imports.wbg.__wbg_uniformLocation_86c4518d2b2dcbb4 = function(arg0, arg1, arg2, arg3) {
        const ret = arg0.uniformLocation(arg1 >>> 0, getStringFromWasm0(arg2, arg3));
        return ret;
    };
    imports.wbg.__wbg_useProgram_535ebedac54f6432 = function(arg0, arg1) {
        arg0.useProgram(arg1 >>> 0);
    };
    imports.wbg.__wbg_viewport_d882f4d024debd22 = function(arg0, arg1, arg2, arg3, arg4) {
        arg0.viewport(arg1, arg2, arg3, arg4);
    };
    imports.wbg.__wbindgen_cast_2241b6af4c4b2941 = function(arg0, arg1) {
        // Cast intrinsic for `Ref(String) -> Externref`.
        const ret = getStringFromWasm0(arg0, arg1);
        return ret;
    };
    imports.wbg.__wbindgen_cast_d6cd19b81560fd6e = function(arg0) {
        // Cast intrinsic for `F64 -> Externref`.
        const ret = arg0;
        return ret;
    };
    imports.wbg.__wbindgen_init_externref_table = function() {
        const table = wasm.__wbindgen_externrefs;
        const offset = table.grow(4);
        table.set(0, undefined);
        table.set(offset + 0, undefined);
        table.set(offset + 1, null);
        table.set(offset + 2, true);
        table.set(offset + 3, false);
        ;
    };

    return imports;
}

function __wbg_finalize_init(instance, module) {
    wasm = instance.exports;
    __wbg_init.__wbindgen_wasm_module = module;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;


    wasm.__wbindgen_start();
    return wasm;
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (typeof module !== 'undefined') {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();

    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }

    const instance = new WebAssembly.Instance(module, imports);

    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (typeof module_or_path !== 'undefined') {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (typeof module_or_path === 'undefined') {
        module_or_path = new URL('vibe_jvm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync };
export default __wbg_init;
