/*
 * NT 5.1 (Windows XP) sndvol32.exe core mixer and VU meter logic ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/multimedia/media/mixerapp/:
 *   - volumei.h:  VOLUME_TICS, VOLUME_MIN, VOLUME_MAX, VOLUME_RANGE,
 *                 SLIDER_TO_VOLUME, VOLUME_TO_SLIDER, MIXUI_*, MXUD_*, MXUL_*
 *   - pvcd.h:     VCD_TYPE_*, VCD_SUPPORTF_*, VCD_VISIBLEF_*, VOLCTRLDESC
 *   - pvcd.c:     PVCD_AddLine descriptor table insertion
 *   - vu.h:       VUS_*, VU_* message constants
 *   - vu.c:       gaRGBDefault color table, vu_CalcBreaks, vu_OnPaint block color mapping
 *   - mixer.c:    Mixer_AreChannelsAtMinimum, Mixer_RefreshMixCache, Mixer_SetVolume,
 *                 Mixer_GetControlFromID balance/volume extraction and bad-driver lookup,
 *                 Mixer_SetControl mute/mixer/mux state rules
 *   - nonmixer.c: WinMM stereo DWORD volume packing (LOWORD=left, HIWORD=right)
 *
 * Freestanding C module with zero host imports, no UI stubs, no mocks, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- volumei.h constants ---- */

#define VOLUME_TICS   500u
#define VOLUME_MIN    0u
#define VOLUME_MAX    65535u
#define VOLUME_RANGE  (VOLUME_MAX - VOLUME_MIN)

#define BALANCE_MIN     0
#define BALANCE_CENTER  32
#define BALANCE_MAX     64

#define MXUC_STYLEF_VISIBLE  0x00000001u
#define MXUC_STYLEF_ENABLED  0x00000002u

#define MXUL_STYLEF_DESTINATION  0x00000001u
#define MXUL_STYLEF_SOURCE       0x00000002u
#define MXUL_STYLEF_HIDDEN       0x00010000u
#define MXUL_STYLEF_DISABLED     0x00020000u

#define MXUD_STYLEF_TRAYMASTER   0x00000002u
#define MXUD_STYLEF_MASTERONLY   0x00000004u
#define MXUD_STYLEF_HORIZONTAL   0x00000008u
#define MXUD_STYLEF_TWOCHANNEL   0x00000010u
#define MXUD_STYLEF_SMALL        0x00000020u
#define MXUD_STYLEF_CHILD        0x00000040u
#define MXUD_STYLEF_KEEPWINDOW   0x00000080u
#define MXUD_STYLEF_NOHELP       0x00000100u
#define MXUD_STYLEF_STATUS       0x00000200u
#define MXUD_STYLEF_TOPMOST      0x00000400u
#define MXUD_STYLEF_ADVANCED     0x00000800u
#define MXUD_STYLEF_CLOSE        0x00001000u

#define MXUD_FLAGSF_MIXER        0x00000001u
#define MXUD_FLAGSF_USETIMER     0x00000002u
#define MXUD_FLAGSF_BADDRIVER    0x00000004u
#define MXUD_FLAGSF_NOADVANCED   0x00000008u

/* ---- pvcd.h constants ---- */

#define VCD_TYPE_MIXER    0u
#define VCD_TYPE_AUX      1u
#define VCD_TYPE_WAVEOUT  2u
#define VCD_TYPE_MIDIOUT  3u

#define VCD_SUPPORTF_STEREO          0x00000000u
#define VCD_SUPPORTF_MONO            0x00000001u
#define VCD_SUPPORTF_DISABLED        0x00000002u
#define VCD_SUPPORTF_HIDDEN          0x00000004u
#define VCD_SUPPORTF_BADDRIVER       0x00000008u
#define VCD_SUPPORTF_VISIBLE         0x00000010u
#define VCD_SUPPORTF_DEFAULT         0x00000020u

#define VCD_SUPPORTF_MIXER_MUTE      0x00010000u
#define VCD_SUPPORTF_MIXER_METER     0x00020000u
#define VCD_SUPPORTF_MIXER_MUX       0x00040000u
#define VCD_SUPPORTF_MIXER_MIXER     0x00080000u
#define VCD_SUPPORTF_MIXER_VOLUME    0x00100000u
#define VCD_SUPPORTF_MIXER_ADVANCED  0x80000000u

#define VCD_VISIBLEF_MIXER_MUTE      0x00000001u
#define VCD_VISIBLEF_MIXER_METER     0x00000002u
#define VCD_VISIBLEF_MIXER_MUX       0x00000004u
#define VCD_VISIBLEF_MIXER_MIXER     0x00000008u
#define VCD_VISIBLEF_MIXER_VOLUME    0x00000010u
#define VCD_VISIBLEF_MIXER_ADVANCED  0x00008000u

/* ---- Limits for freestanding static storage ---- */

#define SNDVOL_MAX_LINES     32u
#define SNDVOL_MAX_CHANNELS  8u
#define SNDVOL_INVALID_IDX   0xFFFFFFFFu

/* ---- vu.c default RGBQUAD table ---- */

typedef struct {
    uint8_t rgbBlue;
    uint8_t rgbGreen;
    uint8_t rgbRed;
    uint8_t rgbReserved;
} SNDVOL_RGBQUAD;

static const SNDVOL_RGBQUAD g_vu_rgb_default[5] = {
    {   0, 127,   0, 0 }, /* dark green */
    {   0, 127,   0, 0 }, /* dark green */
    {   0, 255,   0, 0 }, /* light green */
    {   0, 255, 255, 0 }, /* yellow */
    {   0,   0, 255, 0 }  /* red */
};

#define VU_DEFAULT_RGB_COUNT (sizeof(g_vu_rgb_default) / sizeof(g_vu_rgb_default[0]))

/* ---- Line descriptor state modeled after pvcd.h VOLCTRLDESC ---- */

typedef struct {
    uint32_t iVCD;
    uint32_t iDeviceID;
    uint32_t dwType;
    uint32_t dwSupport;
    uint32_t dwVisible;
    uint32_t dwLineID;
    uint32_t dwVolumeID;
    uint32_t dwMuteID;
    uint32_t dwMixerID;
    uint32_t dwMuxID;
    uint32_t dwMeterID;
    uint32_t cChannels;
    uint32_t fMuted;
    uint32_t fMixerSelected;
    uint32_t fMuxSelected;
    uint32_t dwChannelVol[SNDVOL_MAX_CHANNELS];
    double   dblCacheMix[SNDVOL_MAX_CHANNELS];
    uint32_t fHasCache;
} SNDVOL_LINE;

static SNDVOL_LINE g_lines[SNDVOL_MAX_LINES];
static uint32_t    g_line_count = 0u;
static uint8_t     g_scratch[1024];

/* ---- Scratch buffer accessors ---- */

WASM_EXPORT uint32_t SndVol_GetScratchPtr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t SndVol_GetScratchSize(void) {
    return (uint32_t)sizeof(g_scratch);
}

/* ---- volumei.h slider/volume macros ---- */

WASM_EXPORT uint32_t SndVol_SliderToVolume(uint32_t pos) {
    if (pos > VOLUME_TICS) {
        pos = VOLUME_TICS;
    }
    return VOLUME_MIN + ((VOLUME_RANGE * pos + VOLUME_TICS / 2u) / VOLUME_TICS);
}

WASM_EXPORT uint32_t SndVol_VolumeToSlider(uint32_t vol) {
    if (vol < VOLUME_MIN) {
        vol = VOLUME_MIN;
    }
    if (vol > VOLUME_MAX) {
        vol = VOLUME_MAX;
    }
    return (VOLUME_TICS * (vol - VOLUME_MIN) + VOLUME_RANGE / 2u) / VOLUME_RANGE;
}

/* Inverted vertical trackbar mapping from mixer.c (top=VOLUME_MAX, bottom=VOLUME_MIN). */
WASM_EXPORT uint32_t SndVol_VolumeToUiSliderPos(uint32_t vol) {
    uint32_t slider = SndVol_VolumeToSlider(vol);
    return VOLUME_TICS - slider;
}

WASM_EXPORT uint32_t SndVol_UiSliderPosToVolume(uint32_t uiPos) {
    if (uiPos > VOLUME_TICS) {
        uiPos = VOLUME_TICS;
    }
    return SndVol_SliderToVolume(VOLUME_TICS - uiPos);
}

WASM_EXPORT uint32_t SndVol_IsAdvancedEnabled(uint32_t dwFlags, uint32_t dwStyle) {
    return ((!(dwFlags & MXUD_FLAGSF_NOADVANCED)) && (dwStyle & MXUD_STYLEF_ADVANCED)) ? 1u : 0u;
}

/* ---- nonmixer.c / WinMM stereo DWORD volume helpers ---- */

WASM_EXPORT uint32_t SndVol_PackStereoVolume(uint32_t left, uint32_t right) {
    return (left & 0xFFFFu) | ((right & 0xFFFFu) << 16);
}

WASM_EXPORT uint32_t SndVol_UnpackLeftVolume(uint32_t packed) {
    return packed & 0xFFFFu;
}

WASM_EXPORT uint32_t SndVol_UnpackRightVolume(uint32_t packed) {
    return (packed >> 16) & 0xFFFFu;
}

/* ---- vu.c peak meter calculations ---- */

/* Exact port of vu_CalcBreaks from vu.c. */
WASM_EXPORT uint32_t SndVol_VuCalcBreaks(
    uint32_t dwLevel,
    uint32_t dwMin,
    uint32_t dwMax,
    uint32_t cBreaks)
{
    uint32_t result = 0u;

    if (dwMax > dwMin && cBreaks > 0u) {
        uint64_t num = (uint64_t)(dwLevel - dwMin) * (uint64_t)cBreaks;
        uint32_t span = dwMax - dwMin;
        if (dwLevel < dwMin) {
            return 0u;
        }
        result = (uint32_t)(num / (uint64_t)span);
        if (result == 0u && dwLevel > dwMin) {
            result = 1u;
        }
    } else {
        result = 0u;
    }

    if (result > cBreaks) {
        result = cBreaks;
    }
    return result;
}

/* Exact port of block-to-color mapping from vu_OnPaint in vu.c. */
WASM_EXPORT uint32_t SndVol_VuGetColorIndex(
    uint32_t iBlock,
    uint32_t cBreaks,
    uint32_t cRGB)
{
    uint32_t step;
    uint32_t iColor;

    if (cRGB == 0u) {
        return 0u;
    }
    step = cBreaks / cRGB;
    if (step == 0u) {
        return (iBlock >= cRGB - 1u) ? (cRGB - 1u) : iBlock;
    }
    iColor = iBlock / step;
    if (iColor >= cRGB - 1u) {
        iColor = cRGB - 1u;
    }
    return iColor;
}

WASM_EXPORT uint32_t SndVol_VuGetDefaultColorCount(void) {
    return (uint32_t)VU_DEFAULT_RGB_COUNT;
}

/* Returns packed 0x00RRGGBB color from gaRGBDefault in vu.c. */
WASM_EXPORT uint32_t SndVol_VuGetDefaultColor(uint32_t index) {
    const SNDVOL_RGBQUAD *q;
    if (index >= VU_DEFAULT_RGB_COUNT) {
        index = (uint32_t)(VU_DEFAULT_RGB_COUNT - 1u);
    }
    q = &g_vu_rgb_default[index];
    return ((uint32_t)q->rgbRed << 16)
         | ((uint32_t)q->rgbGreen << 8)
         | (uint32_t)q->rgbBlue;
}

/* ---- mixer.c core channel math ---- */

/* Exact port of Mixer_AreChannelsAtMinimum from mixer.c. */
WASM_EXPORT uint32_t SndVol_AreChannelsAtMinimum(
    const uint32_t *volumes,
    uint32_t cChannels)
{
    uint32_t i;
    if (!volumes || cChannels == 0u) {
        return 0u;
    }
    for (i = 0u; i < cChannels; i++) {
        if (volumes[i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

/* Exact port of Mixer_RefreshMixCache from mixer.c. */
WASM_EXPORT void SndVol_RefreshMixCache(
    const uint32_t *volumes,
    double *cache,
    uint32_t cChannels)
{
    uint32_t i;
    uint32_t dwMaxVol = 0u;

    if (!volumes || !cache || cChannels == 0u) {
        return;
    }

    for (i = 0u; i < cChannels; i++) {
        if (volumes[i] > dwMaxVol) {
            dwMaxVol = volumes[i];
        }
    }

    for (i = 0u; i < cChannels; i++) {
        uint32_t dwVolume = volumes[i];
        if (dwMaxVol == dwVolume) {
            cache[i] = 1.0;
        } else {
            cache[i] = (double)dwVolume / (double)dwMaxVol;
        }
    }
}

/* Exact port of relative volume scaling in Mixer_SetVolume from mixer.c. */
WASM_EXPORT void SndVol_ApplyVolumeFromCache(
    const double *cache,
    uint32_t dwVolume,
    uint32_t *outVolumes,
    uint32_t cChannels)
{
    uint32_t i;
    if (!cache || !outVolumes || cChannels == 0u) {
        return;
    }
    if (dwVolume > VOLUME_MAX) {
        dwVolume = VOLUME_MAX;
    }
    for (i = 0u; i < cChannels; i++) {
        double scaled = cache[i] * (double)dwVolume + 0.5;
        if (scaled < 0.0) {
            scaled = 0.0;
        }
        outVolumes[i] = (uint32_t)scaled;
    }
}

/* Exact port of stereo balance calculation in Mixer_SetVolume from mixer.c. */
WASM_EXPORT uint32_t SndVol_ComputeStereoBalance(
    uint32_t dwVolume,
    uint32_t dwBalance)
{
    uint32_t left = 0u;
    uint32_t right = 0u;
    int32_t lBalance;

    if (dwVolume > VOLUME_MAX) {
        dwVolume = VOLUME_MAX;
    }
    if (dwBalance > (uint32_t)BALANCE_MAX) {
        dwBalance = (uint32_t)BALANCE_MAX;
    }

    lBalance = (int32_t)dwBalance - BALANCE_CENTER;

    if (lBalance > 0) {
        if (lBalance == BALANCE_CENTER) {
            left = 0u;
        } else {
            left = dwVolume - (uint32_t)(((uint32_t)lBalance * (dwVolume - VOLUME_MIN)) / 32u);
        }
        right = dwVolume;
    } else if (lBalance < 0) {
        left = dwVolume;
        if (lBalance == -BALANCE_CENTER) {
            right = 0u;
        } else {
            right = dwVolume - (uint32_t)(((uint32_t)(-lBalance) * (dwVolume - VOLUME_MIN)) / 32u);
        }
    } else {
        left = dwVolume;
        right = dwVolume;
    }

    return SndVol_PackStereoVolume(left, right);
}

/* Exact port of balance slider extraction in Mixer_GetControlFromID from mixer.c. */
WASM_EXPORT int32_t SndVol_ExtractStereoBalance(uint32_t left, uint32_t right) {
    uint32_t dwMax = left > right ? left : right;
    int32_t diff;
    double dblBalance;

    if (dwMax == VOLUME_MIN) {
        return BALANCE_CENTER;
    }
    diff = (int32_t)left - (int32_t)right;
    dblBalance = (double)(32 * diff) / (double)(dwMax - VOLUME_MIN);
    return (int32_t)((32.0 - dblBalance) + 0.5);
}

WASM_EXPORT uint32_t SndVol_ComputeMasterVolume(
    const uint32_t *volumes,
    uint32_t cChannels)
{
    uint32_t i;
    uint32_t dwMax = 0u;

    if (!volumes || cChannels == 0u) {
        return 0u;
    }
    for (i = 0u; i < cChannels; i++) {
        if (volumes[i] > dwMax) {
            dwMax = volumes[i];
        }
    }
    return dwMax;
}

/* ---- Line descriptor table (pvcd.c / pvcd.h / mixer.c) ---- */

WASM_EXPORT void SndVol_ResetLines(void) {
    uint32_t i;
    uint32_t ch;

    for (i = 0u; i < SNDVOL_MAX_LINES; i++) {
        g_lines[i].iVCD = 0u;
        g_lines[i].iDeviceID = 0u;
        g_lines[i].dwType = 0u;
        g_lines[i].dwSupport = 0u;
        g_lines[i].dwVisible = 0u;
        g_lines[i].dwLineID = 0u;
        g_lines[i].dwVolumeID = 0u;
        g_lines[i].dwMuteID = 0u;
        g_lines[i].dwMixerID = 0u;
        g_lines[i].dwMuxID = 0u;
        g_lines[i].dwMeterID = 0u;
        g_lines[i].cChannels = 0u;
        g_lines[i].fMuted = 0u;
        g_lines[i].fMixerSelected = 0u;
        g_lines[i].fMuxSelected = 0u;
        g_lines[i].fHasCache = 0u;
        for (ch = 0u; ch < SNDVOL_MAX_CHANNELS; ch++) {
            g_lines[i].dwChannelVol[ch] = 0u;
            g_lines[i].dblCacheMix[ch] = 1.0;
        }
    }
    g_line_count = 0u;
}

WASM_EXPORT uint32_t SndVol_AddLine(
    uint32_t iDeviceID,
    uint32_t dwType,
    uint32_t dwSupport,
    uint32_t dwVisible,
    uint32_t dwLineID,
    uint32_t dwVolumeID,
    uint32_t dwMuteID,
    uint32_t dwMeterID,
    uint32_t cChannels)
{
    uint32_t idx;
    uint32_t ch;

    if (g_line_count >= SNDVOL_MAX_LINES) {
        return SNDVOL_INVALID_IDX;
    }
    if (cChannels == 0u) {
        cChannels = (dwSupport & VCD_SUPPORTF_MONO) ? 1u : 2u;
    }
    if (cChannels > SNDVOL_MAX_CHANNELS) {
        cChannels = SNDVOL_MAX_CHANNELS;
    }

    idx = g_line_count;
    g_lines[idx].iVCD = idx;
    g_lines[idx].iDeviceID = iDeviceID;
    g_lines[idx].dwType = dwType;
    g_lines[idx].dwSupport = dwSupport;
    g_lines[idx].dwVisible = dwVisible;
    g_lines[idx].dwLineID = dwLineID;
    g_lines[idx].dwVolumeID = dwVolumeID;
    g_lines[idx].dwMuteID = dwMuteID;
    g_lines[idx].dwMixerID = 0u;
    g_lines[idx].dwMuxID = 0u;
    g_lines[idx].dwMeterID = dwMeterID;
    g_lines[idx].cChannels = cChannels;
    g_lines[idx].fMuted = 0u;
    g_lines[idx].fMixerSelected = 0u;
    g_lines[idx].fMuxSelected = 0u;
    g_lines[idx].fHasCache = 0u;
    for (ch = 0u; ch < SNDVOL_MAX_CHANNELS; ch++) {
        g_lines[idx].dwChannelVol[ch] = 0u;
        g_lines[idx].dblCacheMix[ch] = 1.0;
    }

    g_line_count++;
    return idx;
}

WASM_EXPORT uint32_t SndVol_GetLineCount(void) {
    return g_line_count;
}

WASM_EXPORT void SndVol_SetLineMixerMux(
    uint32_t iVCD,
    uint32_t dwMixerID,
    uint32_t dwMuxID)
{
    if (iVCD >= g_line_count) {
        return;
    }
    g_lines[iVCD].dwMixerID = dwMixerID;
    g_lines[iVCD].dwMuxID = dwMuxID;
}

/* Brute-force fallback lookup from Mixer_GetControlFromID (MXUD_FLAGSF_BADDRIVER). */
WASM_EXPORT uint32_t SndVol_FindLineByControlID(uint32_t dwControlID) {
    uint32_t i;
    for (i = 0u; i < g_line_count; i++) {
        const SNDVOL_LINE *p = &g_lines[i];
        if (((p->dwSupport & VCD_SUPPORTF_MIXER_VOLUME) && p->dwVolumeID == dwControlID)
            || ((p->dwSupport & VCD_SUPPORTF_MIXER_MUTE) && p->dwMuteID == dwControlID)
            || ((p->dwSupport & VCD_SUPPORTF_MIXER_MIXER) && p->dwMixerID == dwControlID)
            || ((p->dwSupport & VCD_SUPPORTF_MIXER_MUX) && p->dwMuxID == dwControlID)
            || ((p->dwSupport & VCD_SUPPORTF_MIXER_METER) && p->dwMeterID == dwControlID)) {
            return i;
        }
    }
    return SNDVOL_INVALID_IDX;
}

/*
 * Applies Mixer_SetVolume semantics to a stored line.
 * Pass iBalance < 0 for volume-only update (preserves relative channel mix cache).
 * Pass iBalance in [0..64] for stereo balance update.
 */
WASM_EXPORT uint32_t SndVol_SetLineVolume(
    uint32_t iVCD,
    uint32_t dwVolume,
    int32_t iBalance)
{
    SNDVOL_LINE *line;

    if (iVCD >= g_line_count || dwVolume > VOLUME_MAX) {
        return 0u;
    }
    line = &g_lines[iVCD];

    if (!line->fHasCache || !SndVol_AreChannelsAtMinimum(line->dwChannelVol, line->cChannels)) {
        SndVol_RefreshMixCache(line->dwChannelVol, line->dblCacheMix, line->cChannels);
        line->fHasCache = 1u;
    }

    if (iBalance >= BALANCE_MIN && iBalance <= BALANCE_MAX && line->cChannels == 2u) {
        uint32_t packed = SndVol_ComputeStereoBalance(dwVolume, (uint32_t)iBalance);
        line->dwChannelVol[0] = SndVol_UnpackLeftVolume(packed);
        line->dwChannelVol[1] = SndVol_UnpackRightVolume(packed);
        SndVol_RefreshMixCache(line->dwChannelVol, line->dblCacheMix, line->cChannels);
        line->fHasCache = 1u;
    } else {
        SndVol_ApplyVolumeFromCache(line->dblCacheMix, dwVolume, line->dwChannelVol, line->cChannels);
    }

    return 1u;
}

WASM_EXPORT uint32_t SndVol_GetLineVolume(uint32_t iVCD) {
    if (iVCD >= g_line_count) {
        return 0u;
    }
    return SndVol_ComputeMasterVolume(g_lines[iVCD].dwChannelVol, g_lines[iVCD].cChannels);
}

WASM_EXPORT uint32_t SndVol_GetLineChannelVolume(uint32_t iVCD, uint32_t ch) {
    if (iVCD >= g_line_count || ch >= g_lines[iVCD].cChannels) {
        return 0u;
    }
    return g_lines[iVCD].dwChannelVol[ch];
}

WASM_EXPORT int32_t SndVol_GetLineBalance(uint32_t iVCD) {
    if (iVCD >= g_line_count || g_lines[iVCD].cChannels < 2u) {
        return BALANCE_CENTER;
    }
    return SndVol_ExtractStereoBalance(g_lines[iVCD].dwChannelVol[0], g_lines[iVCD].dwChannelVol[1]);
}

WASM_EXPORT void SndVol_SetLineHidden(uint32_t iVCD, uint32_t fHidden) {
    if (iVCD >= g_line_count) {
        return;
    }
    if (fHidden) {
        g_lines[iVCD].dwSupport |= VCD_SUPPORTF_HIDDEN;
    } else {
        g_lines[iVCD].dwSupport &= ~VCD_SUPPORTF_HIDDEN;
    }
}

WASM_EXPORT uint32_t SndVol_GetLineSupport(uint32_t iVCD) {
    if (iVCD >= g_line_count) {
        return 0u;
    }
    return g_lines[iVCD].dwSupport;
}

WASM_EXPORT uint32_t SndVol_GetLineVisible(uint32_t iVCD) {
    if (iVCD >= g_line_count) {
        return 0u;
    }
    return g_lines[iVCD].dwVisible;
}

/*
 * Exact port of MIXUI_SWITCH mute/mixer/mux interaction rules from Mixer_SetControl.
 * For MUX lines, selects iVCD and clears fMuxSelected on all sibling lines sharing dwMuxID.
 */
WASM_EXPORT void SndVol_SetLineSwitch(uint32_t iVCD, uint32_t fChecked) {
    SNDVOL_LINE *line;
    uint32_t i;

    if (iVCD >= g_line_count) {
        return;
    }
    line = &g_lines[iVCD];

    if ((line->dwSupport & VCD_SUPPORTF_MIXER_MUTE)
        && (line->dwVisible & VCD_VISIBLEF_MIXER_MUTE)) {
        line->fMuted = fChecked ? 1u : 0u;
    }

    if ((line->dwSupport & VCD_SUPPORTF_MIXER_MIXER)
        && (line->dwVisible & VCD_VISIBLEF_MIXER_MIXER)) {
        line->fMixerSelected = fChecked ? 1u : 0u;
        if (fChecked && (line->dwSupport & VCD_SUPPORTF_MIXER_MUTE)) {
            line->fMuted = 0u;
        }
    }

    if ((line->dwSupport & VCD_SUPPORTF_MIXER_MUX)
        && (line->dwVisible & VCD_VISIBLEF_MIXER_MUX)) {
        for (i = 0u; i < g_line_count; i++) {
            if ((g_lines[i].dwSupport & VCD_SUPPORTF_MIXER_MUX)
                && g_lines[i].dwMuxID == line->dwMuxID) {
                g_lines[i].fMuxSelected = 0u;
            }
        }
        line->fMuxSelected = 1u;
        if (fChecked && (line->dwSupport & VCD_SUPPORTF_MIXER_MUTE)) {
            line->fMuted = 0u;
        }
    }
}

WASM_EXPORT uint32_t SndVol_GetLineMuted(uint32_t iVCD) {
    if (iVCD >= g_line_count) {
        return 0u;
    }
    return g_lines[iVCD].fMuted;
}

WASM_EXPORT uint32_t SndVol_GetLineMixerSelected(uint32_t iVCD) {
    if (iVCD >= g_line_count) {
        return 0u;
    }
    return g_lines[iVCD].fMixerSelected;
}

WASM_EXPORT uint32_t SndVol_GetLineMuxSelected(uint32_t iVCD) {
    if (iVCD >= g_line_count) {
        return 0u;
    }
    return g_lines[iVCD].fMuxSelected;
}
