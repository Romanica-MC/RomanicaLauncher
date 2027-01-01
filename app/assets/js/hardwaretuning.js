/**
 * hardwaretuning.js — P1 hardware-aware RAM + GC defaults (plan 6c).
 *
 * Pure functions over measured hardware (total/free RAM, CPU cores, chosen
 * heap): no electron, no config access, no mutation. configmanager.js
 * adopts these in its defaultJavaConfig and resolveSelectedRAM (protected
 * file — see the PR report for the exact adoption diff); until then this
 * module is the tested specification of the defaults and is not yet wired
 * into first-launch config creation.
 *
 * Spec (docs/plans/2026-10-multi-version-and-features.md, 6c P1):
 *   RAM: ~2 GB on 4 GB machines, 3-4 GB on 8 GB, 4-6 GB on 16 GB+ (more
 *   than ~6-8 GB does not help this pack), never above what the PC can
 *   spare and never below the server minimum. The distribution's
 *   recommended value stays the target; hardware only ever caps it down.
 *   GC: G1 by default; generational ZGC on 16 GB+/6+ cores (Java 21+).
 *   Player override in settings stays — these are first-launch defaults.
 */

// Browser/renderer builds load this file as a plain script (no CommonJS
// wrapper), so make sure `exports` exists before the assignments below.
if(typeof module === 'undefined' && typeof globalThis !== 'undefined' && globalThis.exports == null){
    globalThis.exports = {}
}

const GB_MB = 1024

/**
 * The most heap this PC can spare, in MB: the shipped ceiling formula
 * (25% of total RAM held back at <=16 GB; above 16 GB, 4 GB plus an eighth
 * of the excess). Mirrors ConfigManager.getAbsoluteMaxRAM so the settings
 * slider limit and this default agree.
 *
 * @param {number} totalMB Total physical RAM in MB.
 * @returns {number} Ceiling in MB (whole GB, as before).
 */
exports.absoluteMaxMB = function(totalMB){
    const excess = totalMB - 16 * GB_MB
    const reserve = excess > 0 ? 4 * GB_MB + Math.floor(excess / 8) : totalMB / 4
    return Math.floor((totalMB - reserve) / GB_MB) * GB_MB
}

/**
 * Parse a RAM setting ('4G', '4096M', '512K', or a bare MB number) to MB.
 *
 * @param {string|number} ram The RAM value.
 * @returns {number|null} MB, or null when unparseable.
 */
exports.parseRAMMB = function(ram){
    if(typeof ram === 'number' && Number.isFinite(ram)){
        return ram
    }
    if(typeof ram !== 'string'){
        return null
    }
    const match = /^(\d+(?:\.\d+)?)\s*([KMG])?$/i.exec(ram.trim())
    if(match == null){
        return null
    }
    const value = Number.parseFloat(match[1])
    const unit = (match[2] ?? 'M').toUpperCase()
    if(unit === 'G'){
        return value * GB_MB
    }
    if(unit === 'K'){
        return value / GB_MB
    }
    return value
}

/**
 * The default heap for a first launch, in MB.
 *
 * Target is the server recommendation when the index declares one, else
 * the legacy tier (4 GB on 8 GB+ PCs, 3 GB on 6 GB+, 2 GB below). The
 * target is capped by both the total-RAM ceiling (absoluteMaxMB) and a
 * currently-free ceiling (75% of free RAM, rounded down to a 256M step —
 * a PC with 3 GB free gets a 2304M default instead of the full 4096M),
 * and never drops below the server minimum.
 *
 * @param {Object} hw {recommendedMB, minimumMB, totalMB, freeMB} — any may
 * be null/undefined; unknown figures disable only their own cap.
 * @returns {number} Default heap MB.
 */
exports.resolveDefaultRAMMB = function(hw){
    const totalMB = hw.totalMB ?? 0
    const floorMB = hw.minimumMB ?? 2048
    let desiredMB = hw.recommendedMB
    if(desiredMB == null){
        desiredMB = totalMB >= 8 * GB_MB ? 4096 : totalMB >= 6 * GB_MB ? 3072 : 2048
    }
    let ceilingMB = Infinity
    if(totalMB > 0){
        ceilingMB = Math.min(ceilingMB, exports.absoluteMaxMB(totalMB))
    }
    if(hw.freeMB != null && hw.freeMB > 0){
        ceilingMB = Math.min(ceilingMB, Math.floor(hw.freeMB * 0.75 / 256) * 256)
    }
    return Math.max(floorMB, Math.min(desiredMB, ceilingMB))
}

/**
 * G1 region size for a heap: small heaps get small regions (a fixed 32M
 * region on a 2 GB heap leaves too few regions to balance).
 *
 * @param {number} heapMB Heap size in MB.
 * @returns {number} Region size in MB: 8, 16 or 32.
 */
exports.g1HeapRegionSizeMB = function(heapMB){
    if(heapMB <= 2048){
        return 8
    }
    if(heapMB <= 4096){
        return 16
    }
    return 32
}

/**
 * GC pause target by CPU count: demanding 50ms pauses on a 2-core PC just
 * churns the cores the game needs to play. Unknown count (0) gets the
 * middle target.
 *
 * @param {number} cpuCount Logical cores.
 * @returns {number} MaxGCPauseMillis value.
 */
exports.gcPauseMillis = function(cpuCount){
    if(cpuCount >= 8){
        return 50
    }
    if(cpuCount >= 4){
        return 100
    }
    if(cpuCount >= 1){
        return 200
    }
    return 100
}

/**
 * Young-generation size for the Java 8 CMS defaults: a quarter of the
 * heap, clamped to [128M, 1024M] in 128M steps (the shipped fixed 128M
 * starved every heap size).
 *
 * @param {number} heapMB Heap size in MB.
 * @returns {number} -Xmn value in MB.
 */
exports.youngGenMB = function(heapMB){
    const quarter = Math.floor(heapMB / 4 / 128) * 128
    return Math.min(1024, Math.max(128, quarter))
}

/**
 * Strong hardware per plan 6c: 16 GB+ RAM and 6+ cores.
 *
 * @param {number} totalMB Total physical RAM in MB.
 * @param {number} cpuCount Logical cores.
 * @returns {boolean} True when the PC qualifies for generational ZGC.
 */
exports.isStrongHardware = function(totalMB, cpuCount){
    return totalMB >= 16 * GB_MB && cpuCount >= 6
}

/**
 * The default JVM options for a heap on this hardware.
 *
 * Java 17+: ZGC on strong hardware (Java 21+ only; the ZGenerational flag
 * is emitted only before Java 24 removed it), otherwise the G1 set scaled
 * by heap and cores. Java 8: the CMS set with a heap-scaled young generation.
 *
 * @param {number} heapMB Heap size in MB (the resolved default).
 * @param {Object} hw {totalMB, cpuCount, major} suggestedMajor-style Java major.
 * @returns {Array.<string>} JVM options.
 */
exports.jvmOptionsFor = function(heapMB, hw){
    const major = hw.major ?? 17
    if(major <= 8){
        return [
            '-XX:+UseConcMarkSweepGC',
            '-XX:+CMSIncrementalMode',
            '-XX:-UseAdaptiveSizePolicy',
            `-Xmn${exports.youngGenMB(heapMB)}M`
        ]
    }
    if(major >= 21 && exports.isStrongHardware(hw.totalMB ?? 0, hw.cpuCount ?? 0)){
        // Java 24 removed the ZGenerational flag; newer JVMs use ZGC's
        // generational mode without it.
        return major >= 24
            ? ['-XX:+UseZGC']
            : ['-XX:+UseZGC', '-XX:+ZGenerational']
    }
    return [
        '-XX:+UnlockExperimentalVMOptions',
        '-XX:+UseG1GC',
        '-XX:G1NewSizePercent=20',
        '-XX:G1ReservePercent=20',
        `-XX:MaxGCPauseMillis=${exports.gcPauseMillis(hw.cpuCount ?? 0)}`,
        `-XX:G1HeapRegionSize=${exports.g1HeapRegionSizeMB(heapMB)}M`
    ]
}

// Expose the table the renderer's settings script looks for.
if(typeof module === 'undefined' && typeof globalThis !== 'undefined'){
    globalThis.HardwareTuning = globalThis.exports
}
