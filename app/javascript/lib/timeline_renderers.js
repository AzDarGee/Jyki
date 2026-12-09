// Multi-Backend DAW Timeline Renderers:
// 1. WebGpuTimelineRenderer  — Real WGSL Single-Draw-Call Instanced Primitive Pipeline
// 2. WebGl2TimelineRenderer  — Real GLSL ES 3.00 Instanced Primitive Pipeline
// 3. Canvas2dTimelineRenderer — Full 2D Vector Renderer + HiDPI Typography Overlay

import {
  SHAPE_RECT,
  SHAPE_CIRCLE,
  SHAPE_LINE,
  SHAPE_TRIANGLE,
  INSTANCE_FLOATS
} from "lib/timeline_scene"

const INSTANCE_STRIDE_BYTES = INSTANCE_FLOATS * 4 // 48 bytes

const WGSL_TIMELINE_SHADER = `
struct Uniforms {
  viewport: vec2<f32>,
  _pad: vec2<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

struct InstanceIn {
  @location(0) p0: vec4<f32>,
  @location(1) p1: vec4<f32>,
  @location(2) color: vec4<f32>,
};

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) color: vec4<f32>,
  @location(1) localPos: vec2<f32>,
  @location(2) shapeMeta: vec4<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, inst: InstanceIn) -> VertexOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 1.0)
  );

  let uv = corners[vid];
  let shapeType = inst.p1.w;
  var out: VertexOut;
  var px = vec2<f32>(0.0, 0.0);
  out.color = inst.color;
  out.localPos = vec2<f32>(0.0, 0.0);
  out.shapeMeta = vec4<f32>(shapeType, 0.0, 0.0, 0.0);

  if (shapeType < 0.5) {
    // SHAPE_RECT: p0=(x,y,w,h), p1.x=cornerRadius
    let size = inst.p0.zw;
    px = inst.p0.xy + uv * size;
    out.localPos = uv * size - size * 0.5;
    out.shapeMeta = vec4<f32>(0.0, size.x * 0.5, size.y * 0.5, inst.p1.x);
  } else if (shapeType < 1.5) {
    // SHAPE_CIRCLE: p0=(cx,cy,radius,0)
    let r = inst.p0.z;
    let pad = r + 1.25;
    let centered = (uv * 2.0 - vec2<f32>(1.0, 1.0)) * pad;
    px = inst.p0.xy + centered;
    out.localPos = centered;
    out.shapeMeta = vec4<f32>(1.0, r, 0.0, 0.0);
  } else if (shapeType < 2.5) {
    // SHAPE_LINE: p0=(x1,y1,x2,y2), p1.x=thickness
    let a = inst.p0.xy;
    let b = inst.p0.zw;
    let diff = b - a;
    let len = max(length(diff), 0.001);
    let dir = diff / len;
    let norm = vec2<f32>(-dir.y, dir.x);
    let halfW = inst.p1.x * 0.5 + 0.9;
    let along = uv.x * (len + 1.0) - 0.5;
    let perp = (uv.y * 2.0 - 1.0) * halfW;
    px = a + dir * along + norm * perp;
    out.localPos = vec2<f32>(along, perp);
    out.shapeMeta = vec4<f32>(2.0, inst.p1.x * 0.5, len, 0.0);
  } else {
    // SHAPE_TRIANGLE: p0=(x1,y1,x2,y2), p1.xy=(x3,y3)
    if (vid == 0u) {
      px = inst.p0.xy;
    } else if (vid == 1u) {
      px = inst.p0.zw;
    } else {
      px = inst.p1.xy;
    }
    out.shapeMeta = vec4<f32>(3.0, 0.0, 0.0, 0.0);
  }

  let ndcX = (px.x / max(u.viewport.x, 1.0)) * 2.0 - 1.0;
  let ndcY = 1.0 - (px.y / max(u.viewport.y, 1.0)) * 2.0;
  out.position = vec4<f32>(ndcX, ndcY, 0.0, 1.0);
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  let shapeType = in.shapeMeta.x;
  var alpha = in.color.a;

  if (shapeType < 0.5) {
    let radius = in.shapeMeta.w;
    if (radius > 0.25) {
      let halfSize = in.shapeMeta.yz;
      let q = abs(in.localPos) - (halfSize - vec2<f32>(radius, radius));
      let dist = length(max(q, vec2<f32>(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - radius;
      alpha = alpha * (1.0 - smoothstep(-0.6, 0.6, dist));
    }
  } else if (shapeType < 1.5) {
    let r = in.shapeMeta.y;
    let d = length(in.localPos) - r;
    alpha = alpha * (1.0 - smoothstep(-0.75, 0.75, d));
  } else if (shapeType < 2.5) {
    let halfThick = in.shapeMeta.y;
    let d = abs(in.localPos.y) - halfThick;
    alpha = alpha * (1.0 - smoothstep(-0.65, 0.65, d));
  }

  if (alpha <= 0.002) {
    discard;
  }
  return vec4<f32>(in.color.rgb, alpha);
}
`

const GLSL3_VERTEX_SHADER = `#version 300 es
precision highp float;

uniform vec2 u_viewport;

layout(location = 0) in vec4 a_p0;
layout(location = 1) in vec4 a_p1;
layout(location = 2) in vec4 a_color;
layout(location = 3) in vec2 a_uv;

out vec4 v_color;
out vec2 v_localPos;
out vec4 v_shapeMeta;

void main() {
  int vid = gl_VertexID;
  vec2 uv = a_uv;
  float shapeType = a_p1.w;
  vec2 px = vec2(0.0);
  v_color = a_color;
  v_localPos = vec2(0.0);
  v_shapeMeta = vec4(shapeType, 0.0, 0.0, 0.0);

  if (shapeType < 0.5) {
    vec2 size = a_p0.zw;
    px = a_p0.xy + uv * size;
    v_localPos = uv * size - size * 0.5;
    v_shapeMeta = vec4(0.0, size.x * 0.5, size.y * 0.5, a_p1.x);
  } else if (shapeType < 1.5) {
    float r = a_p0.z;
    float pad = r + 1.25;
    vec2 centered = (uv * 2.0 - vec2(1.0)) * pad;
    px = a_p0.xy + centered;
    v_localPos = centered;
    v_shapeMeta = vec4(1.0, r, 0.0, 0.0);
  } else if (shapeType < 2.5) {
    vec2 a = a_p0.xy;
    vec2 b = a_p0.zw;
    vec2 diff = b - a;
    float len = max(length(diff), 0.001);
    vec2 dir = diff / len;
    vec2 norm = vec2(-dir.y, dir.x);
    float halfW = a_p1.x * 0.5 + 0.9;
    float along = uv.x * (len + 1.0) - 0.5;
    float perp = (uv.y * 2.0 - 1.0) * halfW;
    px = a + dir * along + norm * perp;
    v_localPos = vec2(along, perp);
    v_shapeMeta = vec4(2.0, a_p1.x * 0.5, len, 0.0);
  } else {
    if (vid == 0) {
      px = a_p0.xy;
    } else if (vid == 1) {
      px = a_p0.zw;
    } else {
      px = a_p1.xy;
    }
    v_shapeMeta = vec4(3.0, 0.0, 0.0, 0.0);
  }

  float ndcX = (px.x / max(u_viewport.x, 1.0)) * 2.0 - 1.0;
  float ndcY = 1.0 - (px.y / max(u_viewport.y, 1.0)) * 2.0;
  gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
}
`

const GLSL3_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec4 v_color;
in vec2 v_localPos;
in vec4 v_shapeMeta;

out vec4 outColor;

void main() {
  float shapeType = v_shapeMeta.x;
  float alpha = v_color.a;

  if (shapeType < 0.5) {
    float radius = v_shapeMeta.w;
    if (radius > 0.25) {
      vec2 halfSize = v_shapeMeta.yz;
      vec2 q = abs(v_localPos) - (halfSize - vec2(radius));
      float dist = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
      alpha *= (1.0 - smoothstep(-0.6, 0.6, dist));
    }
  } else if (shapeType < 1.5) {
    float r = v_shapeMeta.y;
    float d = length(v_localPos) - r;
    alpha *= (1.0 - smoothstep(-0.75, 0.75, d));
  } else if (shapeType < 2.5) {
    float halfThick = v_shapeMeta.y;
    float d = abs(v_localPos.y) - halfThick;
    alpha *= (1.0 - smoothstep(-0.65, 0.65, d));
  }

  if (alpha <= 0.002) {
    discard;
  }
  outColor = vec4(v_color.rgb, alpha);
}
`

export class WebGpuTimelineRenderer {
  constructor(canvas) {
    this.canvas = canvas
    this.ready = false
    this.device = null
    this.context = null
    this.format = null
    this.pipeline = null
    this.uniformBuffer = null
    this.bindGroup = null
    this.instanceBuffer = null
    this.instanceBufferCapacityBytes = 0
    this.uniformData = new Float32Array(4)
  }

  async init(onStateChange = null) {
    if (!this.canvas || typeof navigator === "undefined" || !navigator.gpu) {
      this.ready = false
      return false
    }

    try {
      const adapter = await navigator.gpu.requestAdapter()
      if (!adapter) return false
      if (adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter || /swiftshader/i.test(adapter.info?.architecture || "")) {
        return false
      }

      const device = await adapter.requestDevice()
      const context = this.canvas.getContext("webgpu")
      if (!context) return false

      const format = navigator.gpu.getPreferredCanvasFormat()
      context.configure({
        device,
        format,
        alphaMode: "opaque"
      })

      const shaderModule = device.createShaderModule({
        label: "Jaku DAW Timeline WGSL Instanced Pipeline",
        code: WGSL_TIMELINE_SHADER
      })

      const uniformBuffer = device.createBuffer({
        label: "Jaku Timeline Uniforms",
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      })

      const pipeline = device.createRenderPipeline({
        label: "Jaku Timeline Render Pipeline",
        layout: "auto",
        vertex: {
          module: shaderModule,
          entryPoint: "vs_main",
          buffers: [
            {
              arrayStride: INSTANCE_STRIDE_BYTES,
              stepMode: "instance",
              attributes: [
                { shaderLocation: 0, offset: 0, format: "float32x4" },
                { shaderLocation: 1, offset: 16, format: "float32x4" },
                { shaderLocation: 2, offset: 32, format: "float32x4" }
              ]
            }
          ]
        },
        fragment: {
          module: shaderModule,
          entryPoint: "fs_main",
          targets: [
            {
              format,
              blend: {
                color: {
                  srcFactor: "src-alpha",
                  dstFactor: "one-minus-src-alpha",
                  operation: "add"
                },
                alpha: {
                  srcFactor: "one",
                  dstFactor: "one-minus-src-alpha",
                  operation: "add"
                }
              }
            }
          ]
        },
        primitive: {
          topology: "triangle-list",
          cullMode: "none"
        }
      })

      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } }
        ]
      })

      this.device = device
      this.context = context
      this.format = format
      this.pipeline = pipeline
      this.uniformBuffer = uniformBuffer
      this.bindGroup = bindGroup
      this.ensureInstanceBuffer(8192 * INSTANCE_STRIDE_BYTES)
      this.ready = true

      device.lost.then(() => {
        this.ready = false
        if (typeof onStateChange === "function") onStateChange()
      })

      return true
    } catch (_err) {
      this.ready = false
      return false
    }
  }

  ensureInstanceBuffer(requiredBytes) {
    if (!this.device) return
    const minBytes = Math.max(4096, requiredBytes)
    if (this.instanceBuffer && this.instanceBufferCapacityBytes >= minBytes) return

    let nextCap = Math.max(8192 * INSTANCE_STRIDE_BYTES, this.instanceBufferCapacityBytes * 2)
    while (nextCap < minBytes) nextCap *= 2

    if (this.instanceBuffer) {
      try {
        this.instanceBuffer.destroy()
      } catch (_e) {
        // Ignore already destroyed buffer
      }
    }

    this.instanceBuffer = this.device.createBuffer({
      label: "Jaku Timeline Instance Buffer",
      size: nextCap,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    })
    this.instanceBufferCapacityBytes = nextCap
  }

  resize(pixelW, pixelH) {
    if (!this.canvas) return
    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = Math.max(1, pixelW)
      this.canvas.height = Math.max(1, pixelH)
    }
  }

  render(scene) {
    if (!this.ready || !this.device || !this.context) return false
    if (this.canvas.width < 1 || this.canvas.height < 1) return false

    try {
      const byteLength = scene.instanceCount * INSTANCE_STRIDE_BYTES
      this.ensureInstanceBuffer(byteLength)

      this.uniformData[0] = scene.width
      this.uniformData[1] = scene.height
      this.uniformData[2] = 0
      this.uniformData[3] = 0
      this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData)

      if (scene.instanceCount > 0) {
        this.device.queue.writeBuffer(
          this.instanceBuffer,
          0,
          scene.instances.buffer,
          scene.instances.byteOffset,
          byteLength
        )
      }

      const texture = this.context.getCurrentTexture()
      const encoder = this.device.createCommandEncoder({ label: "Jaku Timeline Frame" })
      const c = scene.clearColor
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: texture.createView(),
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: c[0], g: c[1], b: c[2], a: 1.0 }
          }
        ]
      })

      if (scene.instanceCount > 0) {
        pass.setPipeline(this.pipeline)
        pass.setBindGroup(0, this.bindGroup)
        pass.setVertexBuffer(0, this.instanceBuffer)
        pass.draw(6, scene.instanceCount, 0, 0)
      }

      pass.end()
      this.device.queue.submit([ encoder.finish() ])
      return true
    } catch (_err) {
      return false
    }
  }

  destroy() {
    this.ready = false
    try {
      this.instanceBuffer?.destroy()
      this.uniformBuffer?.destroy()
      this.device?.destroy()
    } catch (_e) {
      // Ignore cleanup errors
    }
  }
}

export class WebGl2TimelineRenderer {
  constructor(canvas) {
    this.canvas = canvas
    this.ready = false
    this.gl = null
    this.program = null
    this.vao = null
    this.instanceVbo = null
    this.viewportLoc = null
    this.capacityBytes = 0
  }

  init(onStateChange = null) {
    if (!this.canvas) return false
    try {
      const gl = this.canvas.getContext("webgl2", {
        antialias: true,
        alpha: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance"
      })
      if (!gl) return false

      const vs = this.compileShader(gl, gl.VERTEX_SHADER, GLSL3_VERTEX_SHADER)
      const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, GLSL3_FRAGMENT_SHADER)
      if (!vs || !fs) return false

      const program = gl.createProgram()
      gl.attachShader(program, vs)
      gl.attachShader(program, fs)
      gl.linkProgram(program)
      gl.deleteShader(vs)
      gl.deleteShader(fs)

      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program)
        return false
      }

      const vao = gl.createVertexArray()
      const quadVbo = gl.createBuffer()
      const instanceVbo = gl.createBuffer()
      gl.bindVertexArray(vao)

      gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo)
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([
          0.0, 0.0,
          1.0, 0.0,
          0.0, 1.0,
          1.0, 0.0,
          1.0, 1.0,
          0.0, 1.0
        ]),
        gl.STATIC_DRAW
      )
      gl.enableVertexAttribArray(3)
      gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0)
      gl.vertexAttribDivisor(3, 0)

      gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo)

      this.capacityBytes = 8192 * INSTANCE_STRIDE_BYTES
      gl.bufferData(gl.ARRAY_BUFFER, this.capacityBytes, gl.DYNAMIC_DRAW)

      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, INSTANCE_STRIDE_BYTES, 0)
      gl.vertexAttribDivisor(0, 1)

      gl.enableVertexAttribArray(1)
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, INSTANCE_STRIDE_BYTES, 16)
      gl.vertexAttribDivisor(1, 1)

      gl.enableVertexAttribArray(2)
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, INSTANCE_STRIDE_BYTES, 32)
      gl.vertexAttribDivisor(2, 1)

      gl.bindVertexArray(null)

      gl.disable(gl.DEPTH_TEST)
      gl.disable(gl.CULL_FACE)
      gl.enable(gl.BLEND)
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

      this.gl = gl
      this.program = program
      this.vao = vao
      this.quadVbo = quadVbo
      this.instanceVbo = instanceVbo
      this.viewportLoc = gl.getUniformLocation(program, "u_viewport")
      this.ready = true

      this.boundLost = (e) => {
        e.preventDefault()
        this.ready = false
        if (typeof onStateChange === "function") onStateChange()
      }
      this.boundRestored = () => {
        this.init(onStateChange)
        if (typeof onStateChange === "function") onStateChange()
      }
      this.canvas.addEventListener("webglcontextlost", this.boundLost, false)
      this.canvas.addEventListener("webglcontextrestored", this.boundRestored, false)

      return true
    } catch (_err) {
      this.ready = false
      return false
    }
  }

  compileShader(gl, type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader)
      return null
    }
    return shader
  }

  resize(pixelW, pixelH) {
    if (!this.canvas) return
    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = Math.max(1, pixelW)
      this.canvas.height = Math.max(1, pixelH)
    }
  }

  render(scene) {
    if (!this.ready || !this.gl || this.gl.isContextLost()) return false
    if (this.canvas.width < 1 || this.canvas.height < 1) return false

    const gl = this.gl
    const c = scene.clearColor
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(c[0], c[1], c[2], 1.0)
    gl.clear(gl.COLOR_BUFFER_BIT)

    if (scene.instanceCount <= 0) return true

    const floatCount = scene.instanceCount * INSTANCE_FLOATS
    const byteLength = floatCount * 4

    gl.useProgram(this.program)
    gl.uniform2f(this.viewportLoc, scene.width, scene.height)
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceVbo)

    if (byteLength > this.capacityBytes) {
      while (this.capacityBytes < byteLength) this.capacityBytes *= 2
      gl.bufferData(gl.ARRAY_BUFFER, this.capacityBytes, gl.DYNAMIC_DRAW)
    }

    gl.bufferSubData(gl.ARRAY_BUFFER, 0, scene.instances.subarray(0, floatCount))
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, scene.instanceCount)
    gl.bindVertexArray(null)
    return true
  }

  destroy() {
    this.ready = false
    if (this.canvas && this.boundLost) {
      this.canvas.removeEventListener("webglcontextlost", this.boundLost)
      this.canvas.removeEventListener("webglcontextrestored", this.boundRestored)
    }
    if (this.gl) {
      try {
        this.gl.deleteBuffer(this.quadVbo)
        this.gl.deleteBuffer(this.instanceVbo)
        this.gl.deleteVertexArray(this.vao)
        this.gl.deleteProgram(this.program)
        if (!this.gl.isContextLost()) {
          this.gl.getExtension("WEBGL_lose_context")?.loseContext()
        }
      } catch (_e) {
        // Ignore cleanup errors
      }
      this.gl = null
    }
  }
}

export class Canvas2dTimelineRenderer {
  rgbaString(r, g, b, a) {
    return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a.toFixed(3)})`
  }

  renderFull(ctx, dpr, scene) {
    if (!ctx) return false
    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const c = scene.clearColor
    ctx.fillStyle = this.rgbaString(c[0], c[1], c[2], 1.0)
    ctx.fillRect(0, 0, scene.width, scene.height)

    const buf = scene.instances
    const count = scene.instanceCount

    for (let i = 0; i < count; i++) {
      const off = i * INSTANCE_FLOATS
      const shapeType = buf[off + 7]
      const r = buf[off + 8]
      const g = buf[off + 9]
      const b = buf[off + 10]
      const a = buf[off + 11]
      const fill = this.rgbaString(r, g, b, a)

      if (shapeType === SHAPE_RECT) {
        const x = buf[off]
        const y = buf[off + 1]
        const w = buf[off + 2]
        const h = buf[off + 3]
        const rad = buf[off + 4]
        ctx.fillStyle = fill
        if (rad > 0.25 && typeof ctx.roundRect === "function") {
          ctx.beginPath()
          ctx.roundRect(x, y, w, h, Math.min(rad, w * 0.5, h * 0.5))
          ctx.fill()
        } else {
          ctx.fillRect(x, y, w, h)
        }
      } else if (shapeType === SHAPE_CIRCLE) {
        ctx.beginPath()
        ctx.arc(buf[off], buf[off + 1], buf[off + 2], 0, Math.PI * 2)
        ctx.fillStyle = fill
        ctx.fill()
      } else if (shapeType === SHAPE_LINE) {
        ctx.beginPath()
        ctx.moveTo(buf[off], buf[off + 1])
        ctx.lineTo(buf[off + 2], buf[off + 3])
        ctx.strokeStyle = fill
        ctx.lineWidth = buf[off + 4]
        ctx.lineCap = "round"
        ctx.stroke()
      } else if (shapeType === SHAPE_TRIANGLE) {
        ctx.beginPath()
        ctx.moveTo(buf[off], buf[off + 1])
        ctx.lineTo(buf[off + 2], buf[off + 3])
        ctx.lineTo(buf[off + 4], buf[off + 5])
        ctx.closePath()
        ctx.fillStyle = fill
        ctx.fill()
      }
    }

    this.drawTexts(ctx, scene.texts)
    ctx.restore()
    return true
  }

  renderTextOverlay(ctx, dpr, scene) {
    if (!ctx) return false
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.drawTexts(ctx, scene.texts)
    ctx.restore()
    return true
  }

  drawTexts(ctx, texts) {
    if (!texts || texts.length === 0) return
    for (let i = 0; i < texts.length; i++) {
      const item = texts[i]
      if (item.clipRect) {
        ctx.save()
        ctx.beginPath()
        ctx.rect(item.clipRect.x, item.clipRect.y, item.clipRect.w, item.clipRect.h)
        ctx.clip()
      }
      ctx.font = item.font
      ctx.fillStyle = item.color
      ctx.textAlign = item.align
      ctx.textBaseline = item.baseline
      ctx.fillText(item.text, item.x, item.y)
      if (item.clipRect) {
        ctx.restore()
      }
    }
  }
}
