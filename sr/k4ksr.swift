// k4ksr — page super resolution with a fixed-tile Core ML model. Portable CLI, driven only by its arguments.
//
//   k4ksr --model <m.mlpackage|m.mlmodelc> --out <dir> [--units gpu|ane|all] [--format jpg|png] [--quality 0.92]
//         [--max-footprint-gb N] [--max-input-mp N] [--wait-for-inputs S] [--plan] <image>...
//
// - Writes <dir>/<image name>.<format> at the model's scale (no resize). The caller owns <dir> and its cleanup.
// - stdout: JSON lines only — {"event":"model",...}, one {"event":"page",...} per image, {"event":"error",...},
//   and a final {"event":"summary",...}. Human-readable lines go to stderr.
// - --max-footprint-gb: a watchdog samples this process's physical footprint every 100 ms and exits with 137 at
//   85 % of N (default 4). Memory used by macOS services on its behalf (the Neural Engine compiler) is not counted.
// - --max-input-mp: an image over N megapixels (read from its header, before decoding) is refused with an error
//   event and skipped (default 8). The caller gates by size first; this is the last line.
// - --wait-for-inputs: an image that doesn't exist yet is waited for, up to S seconds per image (the caller can start
//   k4ksr before it has every page and drop each file in place, by rename, as it arrives). Default 0: no waiting.
// - --plan: report where Core ML places the model's operations for --units (macOS 14.4+).
// - Exit codes: 0 all pages done, 1 some page failed, 2 usage, 3 model failed to load, 137 memory limit.
import CoreML
import CoreVideo
import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers

func emit(_ obj: [String: Any]) {
    // Doubles as decimals with fixed digits (JSONSerialization would print 46.700000000000003).
    func clean(_ k: String, _ v: Any) -> Any {
        if let d = v as? Double { return NSDecimalNumber(string: String(format: k.hasSuffix("_gb") ? "%.3f" : "%.1f", d)) }
        if let m = v as? [String: Any] { return m.reduce(into: [String: Any]()) { $0[$1.key] = clean($1.key, $1.value) } }
        return v
    }
    let d = try! JSONSerialization.data(withJSONObject: clean("", obj), options: [.sortedKeys, .withoutEscapingSlashes])
    FileHandle.standardOutput.write(d); FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}
func note(_ s: String) { FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }
func ms(_ t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
func r1(_ v: Double) -> Double { (v * 10).rounded() / 10 }
func gb(_ b: UInt64) -> Double { (Double(b) / 1_073_741_824 * 1000).rounded() / 1000 }

func footprintBytes() -> UInt64 {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let kr = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) } }
    return kr == KERN_SUCCESS ? info.phys_footprint : 0
}

func halfArray(_ c: Int, _ h: Int, _ w: Int) -> MLMultiArray {
    var pb: CVPixelBuffer?
    CVPixelBufferCreate(nil, w, c * h, kCVPixelFormatType_OneComponent16Half, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pb)
    return MLMultiArray(pixelBuffer: pb!, shape: [1, NSNumber(value: c), NSNumber(value: h), NSNumber(value: w)])
}

func decode(_ path: String) -> (Int, Int, [UInt8])? {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
    let w = img.width, h = img.height
    var px = [UInt8](repeating: 0, count: w * h * 4)
    let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    return (w, h, px)
}

func encode(_ px: inout [UInt8], _ w: Int, _ h: Int, _ path: String, jpeg: Bool, quality: Double) -> Bool {
    let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    guard let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL,
                                                    (jpeg ? UTType.jpeg : UTType.png).identifier as CFString, 1, nil) else { return false }
    CGImageDestinationAddImage(dst, ctx.makeImage()!, jpeg ? [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary : nil)
    return CGImageDestinationFinalize(dst)
}

// Tile origins along one axis: fixed-size tiles whose cores (t - 2*ctx) cover [0, n); the last one pulled back inside.
func origins(_ n: Int, _ t: Int, _ ctx: Int) -> [(src: Int, core0: Int, core1: Int)] {
    if n <= t { return [(0, 0, n)] }
    var r: [(Int, Int, Int)] = []; var core = 0
    while core < n {
        let core1 = min(core + t - 2 * ctx, n)
        r.append((max(0, min(core - ctx, n - t)), core, core1)); core = core1
    }
    return r
}

func usage() -> Never {
    note("usage: k4ksr --model <m.mlpackage|m.mlmodelc> --out <dir> [--units gpu|ane|all] [--format jpg|png] [--quality 0.92] [--max-footprint-gb 4] [--max-input-mp 8] [--wait-for-inputs 0] [--plan] <image>...")
    exit(2)
}

@main
struct K4KSR {
    static func main() async {
        var model = "", out = "", units = "gpu", format = "jpg", quality = 0.92, maxGB = 4.0, maxMP = 8.0, waitS = 0.0, plan = false
        var images: [String] = []
        var it = CommandLine.arguments.dropFirst().makeIterator()
        while let a = it.next() {
            switch a {
            case "--model": model = it.next() ?? ""
            case "--out": out = it.next() ?? ""
            case "--units": units = it.next() ?? ""
            case "--format": format = it.next() ?? ""
            case "--quality": quality = Double(it.next() ?? "") ?? -1
            case "--max-footprint-gb": maxGB = Double(it.next() ?? "") ?? -1
            case "--max-input-mp": maxMP = Double(it.next() ?? "") ?? -1
            case "--wait-for-inputs": waitS = Double(it.next() ?? "") ?? -1
            case "--plan": plan = true
            case "-h", "--help": usage()
            default: if a.hasPrefix("--") { usage() } else { images.append(a) }
            }
        }
        guard !model.isEmpty, !out.isEmpty, !images.isEmpty, ["gpu", "ane", "all"].contains(units), ["jpg", "png"].contains(format),
              quality > 0, quality <= 1, maxGB > 0, maxMP > 0, waitS >= 0 else { usage() }

        // Memory watchdog: exit at 85 % of the limit; it never lets the process reach the limit unnoticed.
        let trip = UInt64(maxGB * 0.85 * 1_073_741_824)
        var peak: UInt64 = 0
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "watchdog"))
        timer.schedule(deadline: .now(), repeating: .milliseconds(100))
        timer.setEventHandler {
            let f = footprintBytes(); peak = max(peak, f)
            if f > trip {
                emit(["event": "error", "error": "memory limit", "footprint_gb": gb(f), "trip_gb": gb(trip)])
                note(String(format: "k4ksr: footprint %.2f GB passed %.2f GB (85%% of --max-footprint-gb %.1f); exiting", Double(f) / 1_073_741_824, Double(trip) / 1_073_741_824, maxGB))
                exit(137)
            }
        }
        timer.resume()

        try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
        let cu: MLComputeUnits = units == "ane" ? .cpuAndNeuralEngine : units == "all" ? .all : .cpuAndGPU
        let t0 = Date()
        let mdl: MLModel, compiled: URL, compileMs: Double
        do {
            let tc = Date()
            compiled = model.hasSuffix(".mlmodelc") ? URL(fileURLWithPath: model) : try await MLModel.compileModel(at: URL(fileURLWithPath: model))
            compileMs = model.hasSuffix(".mlmodelc") ? 0 : ms(tc)
            let cfg = MLModelConfiguration(); cfg.computeUnits = cu
            mdl = try await MLModel.load(contentsOf: compiled, configuration: cfg)
        } catch {
            emit(["event": "error", "error": "model load failed: \(error.localizedDescription)"]); exit(3)
        }
        let inName = mdl.modelDescription.inputDescriptionsByName.keys.first!
        let outName = mdl.modelDescription.outputDescriptionsByName.keys.first!
        let T = mdl.modelDescription.inputDescriptionsByName[inName]!.multiArrayConstraint!.shape[2].intValue
        let OT = mdl.modelDescription.outputDescriptionsByName[outName]!.multiArrayConstraint!.shape[2].intValue
        let S = OT / T, CTX = 16
        let input = halfArray(3, T, T), output = halfArray(3, OT, OT)
        let opts = MLPredictionOptions(); opts.outputBackings = [outName: output]
        let feats = try! MLDictionaryFeatureProvider(dictionary: [inName: input])
        let tw = Date(); _ = try? await mdl.prediction(from: feats, options: opts); let warmMs = ms(tw)

        var modelEvent: [String: Any] = ["event": "model", "model": URL(fileURLWithPath: model).lastPathComponent, "units": units, "tile": T, "scale": S,
                                         "compile_ms": compileMs, "load_ms": r1(ms(t0) - warmMs - compileMs), "first_tile_ms": warmMs]
        if plan, #available(macOS 14.4, *) {
            var placed: [String: Int] = [:]
            let cfg = MLModelConfiguration(); cfg.computeUnits = cu
            if let p = try? await MLComputePlan.load(contentsOf: compiled, configuration: cfg), case let .program(program) = p.modelStructure,
               let main = program.functions["main"] {
                for op in main.block.operations where op.operatorName != "const" {
                    switch p.deviceUsage(for: op)?.preferred {
                    case .neuralEngine: placed["ane", default: 0] += 1
                    case .gpu: placed["gpu", default: 0] += 1
                    case .cpu: placed["cpu", default: 0] += 1
                    default: placed["other", default: 0] += 1
                    }
                }
            }
            modelEvent["placement"] = placed
        }
        emit(modelEvent)
        note(String(format: "model %@ units %@ tile %d x%d: compile %.0f ms, load %.0f ms, first tile %.0f ms", URL(fileURLWithPath: model).lastPathComponent, units, T, S, compileMs, ms(t0) - warmMs - compileMs, warmMs))

        var totals: [Double] = [], failed = 0, mpSum = 0.0
        for path in images {
            let tw0 = Date()
            while !FileManager.default.fileExists(atPath: path) && Date().timeIntervalSince(tw0) < waitS { try? await Task.sleep(nanoseconds: 20_000_000) }
            if !FileManager.default.fileExists(atPath: path) {
                emit(["event": "error", "image": path, "error": "missing input"]); failed += 1; continue
            }
            let p0 = Date()
            if let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
               let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
               let pw = props[kCGImagePropertyPixelWidth] as? Int, let ph = props[kCGImagePropertyPixelHeight] as? Int,
               Double(pw * ph) > maxMP * 1e6 {
                emit(["event": "error", "image": path, "error": "too large", "in": [pw, ph], "max_input_mp": maxMP]); failed += 1; continue
            }
            guard let (w, h, px) = decode(path) else {
                emit(["event": "error", "image": path, "error": "cannot decode"]); failed += 1; continue
            }
            let p1 = Date()
            var outPx = [UInt8](repeating: 255, count: w * S * h * S * 4)
            var predictMs = 0.0, tiles = 0
            for oy in origins(h, T, CTX) { for ox in origins(w, T, CTX) {
                input.withUnsafeMutableBytes { raw, st in
                    let p = raw.bindMemory(to: Float16.self)
                    for y in 0..<T { let sy = min(oy.src + y, h - 1)
                        for x in 0..<T { let sx = min(ox.src + x, w - 1), i = (sy * w + sx) * 4
                            p[y * st[2] + x * st[3]] = Float16(Float(px[i]) / 255)
                            p[st[1] + y * st[2] + x * st[3]] = Float16(Float(px[i + 1]) / 255)
                            p[2 * st[1] + y * st[2] + x * st[3]] = Float16(Float(px[i + 2]) / 255) } }
                }
                let tp = Date(); _ = try? await mdl.prediction(from: feats, options: opts); predictMs += Date().timeIntervalSince(tp) * 1000; tiles += 1
                output.withUnsafeMutableBytes { raw, st in
                    let p = raw.bindMemory(to: Float16.self)
                    for y in (oy.core0 * S)..<(oy.core1 * S) { let ty = y - oy.src * S
                        for x in (ox.core0 * S)..<(ox.core1 * S) { let tx = x - ox.src * S, o = (y * w * S + x) * 4
                            for c in 0..<3 { outPx[o + c] = UInt8(max(0, min(255, (Float(p[c * st[1] + ty * st[2] + tx * st[3]]) * 255).rounded()))) } } }
                }
            } }
            let p2 = Date()
            let name = URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent
            let dest = "\(out)/\(name).\(format)"
            guard encode(&outPx, w * S, h * S, dest, jpeg: format == "jpg", quality: quality) else {
                emit(["event": "error", "image": path, "error": "cannot write \(dest)"]); failed += 1; continue
            }
            let total = ms(p0); totals.append(total); mpSum += Double(w * h) / 1e6
            let size = (try? FileManager.default.attributesOfItem(atPath: dest)[.size] as? Int) ?? 0
            emit(["event": "page", "image": path, "output": dest, "in": [w, h], "out": [w * S, h * S], "tiles": tiles,
                  "predict_ms": r1(predictMs), "tiling_ms": r1(p2.timeIntervalSince(p1) * 1000 - predictMs),
                  "decode_ms": (p1.timeIntervalSince(p0) * 10000).rounded() / 10, "encode_ms": ms(p2), "total_ms": total, "output_bytes": size,
                  "footprint_gb": gb(footprintBytes())])
            note(String(format: "%@ %dx%d -> %dx%d: %d tiles, predict %.0f ms, total %.0f ms", name, w, h, w * S, h * S, tiles, predictMs, total))
        }
        timer.cancel()
        let sorted = totals.sorted()
        emit(["event": "summary", "pages": totals.count, "failed": failed, "median_page_ms": sorted.isEmpty ? 0 : sorted[sorted.count / 2],
              "max_page_ms": sorted.last ?? 0, "sum_ms": r1(totals.reduce(0, +)), "ms_per_input_mp": mpSum > 0 ? (totals.reduce(0, +) / mpSum).rounded() : 0,
              "peak_footprint_gb": gb(peak), "max_footprint_gb": maxGB])
        exit(failed > 0 ? 1 : 0)
    }
}
