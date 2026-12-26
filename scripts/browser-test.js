import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createServer } from '../server.js';

const { server } = createServer({ key: 'mock-project-key' });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.MATHCAM_CHROMIUM || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  await context.addInitScript(() => {
    window.captureRequests = [];
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = options => {
      window.captureRequests.push(options);
      return original(options);
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => console.error(error.message));
  const remote = await context.newPage();
  await remote.goto(origin);
  await page.goto(origin);
  assert.deepEqual(await page.evaluate(() => window.captureRequests), []);
  let failStartup = true;
  let requests = 0;
  await page.route('**/api/live/start', async route => {
    requests++;
    if (failStartup) {
      await route.fulfill({ status: 403, json: { error: 'Model access denied (test)' } });
      return;
    }
    const { sdp } = route.request().postDataJSON();
    assert.match(sdp, /m=video /);
    assert.match(sdp, /H264\/90000/);
    const answer = await remote.evaluate(async offer => {
      const peer = new RTCPeerConnection();
      window.testPeer = peer;
      peer.ontrack = ({ track }) => {
        if (track.kind !== 'video') return;
        const view = document.createElement('video');
        view.muted = true;
        view.srcObject = new MediaStream([track]);
        document.body.append(view);
        void view.play();
        view.requestVideoFrameCallback(() => { window.videoFrameReceived = true; });
      };
      peer.ondatachannel = ({ channel }) => {
        const send = event => channel.send(JSON.stringify(event));
        channel.onopen = () => send({ type: 'session.started', session: { id: 'live_mock' } });
        channel.onmessage = ({ data }) => {
          const event = JSON.parse(data);
          if (event.type === 'session.thinking.append') {
            window.receivedQuestion = event.content;
            send({ type: 'session.output_transcript.delta', delta: 'Phản hồi mô phỏng.' });
          }
          if (event.type === 'session.close') send({ type: 'session.closed', usage: { seconds: 3, video_seconds: 3 } });
        };
      };
      await peer.setRemoteDescription({ type: 'offer', sdp: offer });
      await peer.setLocalDescription(await peer.createAnswer());
      if (peer.iceGatheringState !== 'complete') {
        await new Promise(resolve => peer.addEventListener('icegatheringstatechange', () => {
          if (peer.iceGatheringState === 'complete') resolve();
        }));
      }
      return peer.localDescription.sdp;
    }, sdp);
    await route.fulfill({ status: 201, json: { sessionId: 'live_mock', deadline: Date.now() + 60000, sdp: answer } });
  });
  await page.route('**/api/live/heartbeat', route => route.fulfill({ json: { deadline: Date.now() + 60000 } }));
  await page.getByRole('button', { name: 'Mở Preview' }).click();
  await page.waitForFunction(() => document.getElementById('preview').videoWidth > 0);
  assert.equal(requests, 0);
  await page.evaluate(() => { window.originalCamera = document.getElementById('preview').srcObject.getVideoTracks()[0]; });
  await page.getByRole('button', { name: 'Bắt đầu AI Live', exact: true }).click();
  await page.getByText('Model access denied (test)').waitFor().catch(async error => {
    throw new Error('Startup state: ' + await page.locator('#ai-state').innerText() + ' · ' + await page.locator('#notice').innerText(), { cause: error });
  });
  assert.equal(await page.evaluate(() => window.originalCamera.readyState), 'live');

  failStartup = false;
  await page.getByRole('button', { name: 'Bắt đầu Silent AI Live' }).click();
  await page.getByText('Đang gửi', { exact: true }).waitFor();
  await remote.waitForFunction(() => window.videoFrameReceived === true);
  assert.deepEqual(await page.evaluate(() => window.captureRequests.map(item => item.audio)), [false]);
  await page.getByRole('textbox', { name: 'Hỏi về phần đang thấy trên vở' }).fill('Dòng cuối có đúng không?');
  await page.getByRole('button', { name: 'Gửi', exact: true }).click();
  await page.getByText('Phản hồi mô phỏng.', { exact: false }).waitFor();
  assert.match(await remote.evaluate(() => window.receivedQuestion), /Dòng cuối/);
  await page.getByRole('button', { name: 'Chuyển AI Live' }).click();
  await page.getByRole('button', { name: 'Bật mic' }).click();
  await page.locator('#mic-state').getByText('Bật', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Chuyển Silent AI Live' }).click();
  await page.locator('#mic-state').getByText('Tắt', { exact: true }).waitFor();
  assert.equal(requests, 2);
  assert.equal(await page.locator('#audio').evaluate(element => element.muted), true);
  await page.getByRole('button', { name: 'Dừng phiên và camera' }).click();
  await page.locator('#ai-state').getByText('Chưa kết nối', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.originalCamera.readyState), 'ended');
  assert.equal(await page.locator('#preview').evaluate(element => element.srcObject), null);
  console.log('Browser test passed: genuine H.264 RTP and decoded frames at a local test peer; GPT-Live was mocked.');
} finally {
  await browser?.close();
  server.close();
}
