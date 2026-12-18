// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Native macOS Apple Vision 3D + MV-HEVC Spatial Video 3D Pose Extractor for Waterworld 47-DOF Robotics.
// Compiles cleanly with: swiftc -O scripts/extract-spatial-mocap.swift -o /tmp/extract-spatial-mocap
// Usage: /tmp/extract-spatial-mocap <input.MOV> <output.json> [stride=1]

import Foundation
import AVFoundation
import Vision
import VideoToolbox
import CoreMedia
import simd

struct FramePose: Codable {
  let frame: Int
  let t: Double
  let bodyHeightM: Float
  let joints3D: [String: [Float]]      // 17 metric 3D joints in camera-meter space [x, y, z]
  let joints2DL: [String: [Float]]     // 2D normalized [x, y, conf] left/primary eye
  let stereoDepthM: [String: Float]?   // Optional MV-HEVC dual-eye stereo triangulated depth (m)
}

struct MocapExport: Codable {
  let source: String
  let width: Int
  let height: Int
  let fps: Double
  let durationS: Double
  let stereoBaselineM: Double
  let hfovDeg: Double
  let dispAdjFrac: Double
  let dualEyeFrames: Int
  let frames: [FramePose]
}

@available(macOS 14.0, *)
func run() async throws {
  let args = CommandLine.arguments
  guard args.count >= 3 else {
    fputs("Usage: extract-spatial-mocap <input.MOV> <output.json> [stride=1]\n", stderr)
    exit(1)
  }
  let inputURL = URL(fileURLWithPath: args[1])
  let outputURL = URL(fileURLWithPath: args[2])
  let stride = args.count >= 4 ? max(1, Int(args[3]) ?? 1) : 1

  let asset = AVURLAsset(url: inputURL)
  guard let track = try await asset.loadTracks(withMediaType: .video).first else {
    fputs("No video track found in \(inputURL.path)\n", stderr)
    exit(1)
  }
  let natSize = try await track.load(.naturalSize)
  let nominalFps = Double(try await track.load(.nominalFrameRate))
  let duration = try await asset.load(.duration).seconds
  let width = Int(natSize.width)
  let height = Int(natSize.height)

  // Apple iPhone 18 Pro Spatial MV-HEVC defaults (refined from track format description when present)
  var baselineM = 0.01924
  var hfovDeg = 63.4
  var dispAdjFrac = 0.02
  if let fmts = try? await track.load(.formatDescriptions), let desc = fmts.first {
    if let ext = CMFormatDescriptionGetExtensions(desc) as? [String: Any] {
      if let b = ext["StereoCameraBaseline"] as? NSNumber { baselineM = b.doubleValue * 1e-6 }
      if let f = ext["HorizontalFieldOfView"] as? NSNumber { hfovDeg = f.doubleValue * 1e-3 }
      if let d = ext["HorizontalDisparityAdjustment"] as? NSNumber { dispAdjFrac = d.doubleValue * 1e-4 }
    }
  }
  let focalPx = (Double(width) * 0.5) / tan((hfovDeg * 0.5) * .pi / 180.0)
  fputs(String(format: "Source: %dx%d @ %.2f fps (%.2fs) | stereo baseline=%.2fmm hfov=%.2f° fx=%.1fpx\n",
               width, height, nominalFps, duration, baselineM * 1000.0, hfovDeg, focalPx), stderr)

  // Try dual-eye MV-HEVC decoding first; fall back automatically to single-eye pixel buffer if unavailable.
  var reader = try AVAssetReader(asset: asset)
  var outputSettings: [String: Any] = [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    AVVideoDecompressionPropertiesKey: [
      kVTDecompressionPropertyKey_RequestedMVHEVCVideoLayerIDs as String: [0, 1]
    ]
  ]
  var output = AVAssetReaderTrackOutput(track: track, outputSettings: outputSettings)
  output.alwaysCopiesSampleData = false
  if reader.canAdd(output) {
    reader.add(output)
  } else {
    reader = try AVAssetReader(asset: asset)
    outputSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    output = AVAssetReaderTrackOutput(track: track, outputSettings: outputSettings)
    output.alwaysCopiesSampleData = false
    reader.add(output)
  }
  if !reader.startReading() {
    // Fallback without RequestedMVHEVCVideoLayerIDs if driver rejected it
    reader = try AVAssetReader(asset: asset)
    output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
    ])
    output.alwaysCopiesSampleData = false
    reader.add(output)
    guard reader.startReading() else {
      fputs("AVAssetReader failed to start: \(String(describing: reader.error))\n", stderr)
      exit(1)
    }
  }

  let req3D = VNDetectHumanBodyPose3DRequest()
  let req2DL = VNDetectHumanBodyPoseRequest()
  let req2DR = VNDetectHumanBodyPoseRequest()

  let joint3DNames: [(String, VNHumanBodyPose3DObservation.JointName)] = [
    ("root", .root),
    ("spine", .spine),
    ("centerShoulder", .centerShoulder),
    ("centerHead", .centerHead),
    ("topHead", .topHead),
    ("leftShoulder", .leftShoulder),
    ("leftElbow", .leftElbow),
    ("leftWrist", .leftWrist),
    ("rightShoulder", .rightShoulder),
    ("rightElbow", .rightElbow),
    ("rightWrist", .rightWrist),
    ("leftHip", .leftHip),
    ("leftKnee", .leftKnee),
    ("leftAnkle", .leftAnkle),
    ("rightHip", .rightHip),
    ("rightKnee", .rightKnee),
    ("rightAnkle", .rightAnkle),
  ]

  let joint2DNames: [(String, VNHumanBodyPoseObservation.JointName)] = [
    ("nose", .nose), ("neck", .neck), ("root", .root),
    ("leftShoulder", .leftShoulder), ("leftElbow", .leftElbow), ("leftWrist", .leftWrist),
    ("rightShoulder", .rightShoulder), ("rightElbow", .rightElbow), ("rightWrist", .rightWrist),
    ("leftHip", .leftHip), ("leftKnee", .leftKnee), ("leftAnkle", .leftAnkle),
    ("rightHip", .rightHip), ("rightKnee", .rightKnee), ("rightAnkle", .rightAnkle),
  ]

  var frames: [FramePose] = []
  var frameIdx = 0
  var dualEyeFrames = 0
  let tStart = CFAbsoluteTimeGetCurrent()

  while let sample = output.copyNextSampleBuffer() {
    defer { frameIdx += 1 }
    if frameIdx % stride != 0 { continue }
    let pts = CMSampleBufferGetPresentationTimeStamp(sample).seconds

    var leftBuf: CVPixelBuffer? = nil
    var rightBuf: CVPixelBuffer? = nil

    if let tagged = sample.taggedBuffers, tagged.count >= 2 {
      for tb in tagged {
        var isRight = false
        for tag in tb.tags {
          if tag == .stereoView(.rightEye) { isRight = true }
        }
        if case let .pixelBuffer(pb) = tb.buffer {
          if isRight { rightBuf = pb } else { leftBuf = pb }
        }
      }
      if leftBuf != nil && rightBuf != nil { dualEyeFrames += 1 }
    }
    if leftBuf == nil {
      leftBuf = CMSampleBufferGetImageBuffer(sample)
    }
    guard let pbL = leftBuf else { continue }

    let handlerL = VNImageRequestHandler(cvPixelBuffer: pbL, orientation: .up, options: [:])
    try? handlerL.perform([req3D, req2DL])

    guard let obs3D = req3D.results?.first else { continue }
    var j3: [String: [Float]] = [:]
    for (name, jn) in joint3DNames {
      if let p = try? obs3D.recognizedPoint(jn) {
        let pos = p.position.columns.3
        j3[name] = [pos.x, pos.y, pos.z]
      }
    }
    guard j3.count >= 12 else { continue }

    var j2L: [String: [Float]] = [:]
    if let obs2L = req2DL.results?.first {
      for (name, jn) in joint2DNames {
        if let p = try? obs2L.recognizedPoint(jn), p.confidence > 0.15 {
          j2L[name] = [Float(p.location.x), Float(p.location.y), p.confidence]
        }
      }
    }

    var stereoD: [String: Float]? = nil
    if let pbR = rightBuf {
      let handlerR = VNImageRequestHandler(cvPixelBuffer: pbR, orientation: .up, options: [:])
      try? handlerR.perform([req2DR])
      if let obs2R = req2DR.results?.first {
        var dm: [String: Float] = [:]
        for (name, jn) in joint2DNames {
          if let pL = j2L[name], let pR = try? obs2R.recognizedPoint(jn), pR.confidence > 0.25 {
            // Stereo disparity in pixels (including Apple MV-HEVC horizontalDisparityAdjustment!)
            let xL = Double(pL[0]) * Double(width)
            let xR = Double(pR.location.x) * Double(width)
            let dispPx = (xL - xR) + dispAdjFrac * Double(width)
            if dispPx > 2.0 && dispPx < 400.0 {
              let zM = (focalPx * baselineM) / dispPx
              if zM > 0.4 && zM < 10.0 { dm[name] = Float(zM) }
            }
          }
        }
        if !dm.isEmpty { stereoD = dm }
      }
    }

    frames.append(FramePose(
      frame: frameIdx,
      t: pts,
      bodyHeightM: obs3D.bodyHeight,
      joints3D: j3,
      joints2DL: j2L,
      stereoDepthM: stereoD
    ))

    if frames.count % 250 == 0 {
      let el = CFAbsoluteTimeGetCurrent() - tStart
      fputs(String(format: "  extracted %d poses (frame %d, t=%.1fs, dualEye=%d, %.1f fps)\n",
                   frames.count, frameIdx, pts, dualEyeFrames, Double(frameIdx + 1) / max(0.01, el)), stderr)
    }
  }

  let export = MocapExport(
    source: inputURL.lastPathComponent,
    width: width,
    height: height,
    fps: nominalFps,
    durationS: duration,
    stereoBaselineM: baselineM,
    hfovDeg: hfovDeg,
    dispAdjFrac: dispAdjFrac,
    dualEyeFrames: dualEyeFrames,
    frames: frames
  )
  let data = try JSONEncoder().encode(export)
  try data.write(to: outputURL)
  let el = CFAbsoluteTimeGetCurrent() - tStart
  fputs(String(format: "DONE: wrote %d 3D poses (%d dual-eye MV-HEVC frames) in %.1fs -> %s (%.1f MB)\n",
               frames.count, dualEyeFrames, el, outputURL.path, Double(data.count) / 1e6), stderr)
}

if #available(macOS 14.0, *) {
  let sem = DispatchSemaphore(value: 0)
  Task {
    do { try await run() } catch { fputs("Error: \(error)\n", stderr); exit(1) }
    sem.signal()
  }
  sem.wait()
} else {
  fputs("Requires macOS 14.0+\n", stderr)
  exit(1)
}
