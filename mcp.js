import { readFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const id = z.string().uuid();
const region = z.object({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  width: z.number().positive().max(1), height: z.number().positive().max(1),
}).strict();
const recent = { limit: z.number().int().min(1).max(12).default(3), images: z.boolean().default(false) };
const pairs = { before: id, after: id };

const tools = {
  list_cameras: ['List cameras visible in the open MathCam tab.', {}],
  connect_camera: ['Check the selected camera connection. A browser gesture is required to open a camera.', { id: z.string().max(256).optional() }],
  disconnect_camera: ['Stop the active camera, local recording and AI session. Requires local control permission.', {}],
  get_camera_status: ['Read camera, microphone and connection state.', {}],
  capture_photo: ['Capture one full-resolution local webcam image.', {}],
  get_latest_frame: ['Capture the current local webcam frame.', {}],
  get_frame_by_id: ['Return an image from the tab’s recent frame buffer.', { id }],
  get_recent_frames: ['Get recent buffered local frames. Request images to include up to three frames.', recent],
  start_recording: ['Start a video-only recording in the browser tab. Requires local control permission.', {}],
  pause_recording: ['Pause the browser recording.', {}],
  resume_recording: ['Resume the browser recording.', {}],
  stop_recording: ['Stop and finalize the browser recording.', {}],
  get_recording_status: ['Get the browser recording state.', {}],
  get_recording_metadata: ['Read metadata for a browser-local recording. Download in MathCam.', { id: id.optional() }],
  crop_frame: ['Crop a buffered frame using coordinates normalized to 0–1.', { id, region }],
  enhance_frame: ['Apply grayscale and contrast to a buffered frame.', { id }],
  get_document_region: ['Get a normalized crop of a buffered document image.', { id, region }],
  compare_frames: ['Compare two frames for pixel changes and report approximate normalized bounds.', pairs],
  get_recent_visual_context: ['Get recent local visual context. Request images to include up to three frames.', recent],
  get_changed_regions: ['Find the bounding region of approximate pixel changes.', pairs],
  get_math_work_snapshot: ['Capture full-resolution visible mathematical work from the local camera.', {}],
  get_live_session_status: ['Read actual GPT-Live connection and video transmission indicators.', {}],
  get_latest_live_frame: ['Capture a local reference frame during a connected AI Live session.', {}],
  get_live_session_metadata: ['Read session ID, timing, usage and transport metadata.', {}],
  get_recent_live_frames: ['Get locally buffered frames from the current AI Live session. These are reference images.', recent],
  get_live_session_recording: ['Get metadata for a local recording associated with a live session. Download from the browser tab.', { id: z.string().max(128).optional() }],
};

const asText = value => ({ type: 'text', text: JSON.stringify(value) });
function content(value) {
  if (Array.isArray(value) && value.some(frame => frame.image)) return value.flatMap(content);
  if (value && typeof value.image === 'string') {
    const { image, ...metadata } = value;
    return [asText(metadata), { type: 'image', mimeType: 'image/jpeg', data: image.split(',')[1] }];
  }
  return [asText(value)];
}

const port = Number(process.env.MATHCAM_PORT ?? 3737);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('MATHCAM_PORT không hợp lệ.');
const server = new McpServer({ name: 'mathcam-mcp', version: '0.1.0' });
for (const [name, [description, fields]] of Object.entries(tools)) {
  server.registerTool(name, { description, inputSchema: z.object(fields).strict() }, async args => {
    try {
      const token = await readFile(new URL('./.mathcam/mcp-token', import.meta.url), 'utf8');
      const response = await fetch('http://127.0.0.1:' + port + '/bridge/tool', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ tool: name, args }), signal: AbortSignal.timeout(12000),
      });
      const result = await response.json();
      if (result.error) return { isError: true, content: [asText(result.error)] };
      return { content: content(result.value) };
    } catch (error) {
      const message = error.code === 'ENOENT' ? 'Khởi động MathCam và bật kết nối MCP trước.' : 'Không nhận được phản hồi từ MathCam trên loopback.';
      return { isError: true, content: [asText(message)] };
    }
  });
}
await server.connect(new StdioServerTransport());
