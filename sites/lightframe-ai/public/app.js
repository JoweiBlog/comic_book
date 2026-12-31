const $ = selector => document.querySelector(selector);
const form = $('#creator');
const promptInput = $('#prompt');
const player = $('#player');
const files = [];
const allowed = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'];
const stages = {
  preparing: '正在读取参考素材', uploading: '正在上传参考素材', analyzing: '正在分析创意并提交任务', submitting: '正在提交视频生成任务',
  queued: '已提交，等待生成', generating: '正在生成视频', saving: '正在保存成片',
  reconnecting: '连接中断，正在重新查询进度',
};
let busy = false;
let records = [];
let selectedId;
let startedAt;
let timer;
let revision = 0;

fetch('/api/videos/options').then(res => res.json()).then(options => {
  if (options.videoFormat !== 'happywan') $('select[name="duration"] option[value="2"]')?.remove();
  const provider = options.analysisProvider === 'qianwen' ? '千问' : options.analysisHost;
  $('#analysis-provider').textContent = [provider, options.analysisModel].filter(Boolean).join(' · ');
}).catch(() => {});

function notify(message = '') {
  $('#notice').hidden = !message;
  $('#notice').textContent = message;
}

function updateClock() {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  $('#elapsed').textContent = startedAt ? [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':') : '';
}
setInterval(updateClock, 1000);

function setStage(status, since, count = 1) {
  startedAt = since;
  updateClock();
  busy = Boolean(status);
  $('.pending').hidden = !busy;
  $('#stage').textContent = (stages[status] || '') + (count > 1 ? ' · 共 ' + count + ' 条任务' : '');
  $('#stage-note').textContent = status === 'reconnecting' ? '请检查网络和 ChatGPT 登录状态。页面会自动重连，不会重复提交。'
    : status === 'queued' || status === 'generating' || status === 'saving'
      ? '保持页面打开可自动保存到云端。若关闭，请及时返回以取回成片。'
      : '请保持页面打开，等待提交完成。';
  $('#submit').disabled = busy;
  $('#submit span').textContent = busy ? '生成中…' : '一键成片';
}

function addFiles(list) {
  notify();
  for (const file of list) {
    if (!allowed.includes(file.type)) return notify('请上传 JPG、PNG、WebP 图片或 MP4、MOV 视频。');
    if (files.length === 4) return notify('每次最多使用 4 个素材。');
    const video = file.type.startsWith('video/');
    if (video && files.some(f => f.type.startsWith('video/'))) return notify('每次最多使用一段视频。');
    const limit = video ? 50 : 10;
    if (!file.size || file.size > limit * 1024 * 1024) return notify('文件为空或超过 ' + limit + ' MB。');
    files.push(file);
    const url = URL.createObjectURL(file);
    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    thumb.title = file.name;
    const preview = document.createElement(video ? 'video' : 'img');
    if (video) {
      preview.muted = true;
      preview.playsInline = true;
    }
    preview.src = url;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.setAttribute('aria-label', '移除 ' + file.name);
    remove.innerHTML = '<svg><use href="#i-close"/></svg>';
    remove.onclick = () => {
      files.splice(files.indexOf(file), 1);
      URL.revokeObjectURL(url);
      thumb.remove();
      updateUpload();
      notify();
    };
    thumb.append(preview, remove);
    $('#thumbnails').append(thumb);
    updateUpload();
  }
}
function updateUpload() {
  $('#upload').hidden = files.length === 4;
  $('#hint').hidden = files.length > 0;
}

$('#upload').onclick = () => $('#files').click();
$('#files').onchange = event => {
  addFiles(event.target.files);
  event.target.value = '';
};
form.ondragover = event => {
  event.preventDefault();
  form.classList.add('drag');
};
form.ondragleave = event => {
  if (!form.contains(event.relatedTarget)) form.classList.remove('drag');
};
form.ondrop = event => {
  event.preventDefault();
  form.classList.remove('drag');
  addFiles(event.dataTransfer.files);
};
promptInput.onpaste = event => {
  if (event.clipboardData.files.length) {
    event.preventDefault();
    addFiles(event.clipboardData.files);
  }
};
promptInput.oninput = () => {
  $('#count').textContent = promptInput.value.length;
  notify();
};
for (const select of form.querySelectorAll('select')) {
  select.onchange = () => {
    select.parentElement.querySelector('span').textContent = select.selectedOptions[0].textContent;
  };
}
for (const idea of document.querySelectorAll('.idea')) {
  idea.onclick = () => {
    promptInput.value = idea.dataset.prompt;
    promptInput.oninput();
    promptInput.focus();
    promptInput.scrollTop = 0;
  };
}

function dateOf(record) {
  return new Date(record.time).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function describe(record, video) {
  const duration = record.duration || Math.round(video?.duration || 0);
  const resolution = record.resolution || (video?.videoHeight && Math.min(video.videoWidth, video.videoHeight) + 'P');
  return [dateOf(record), resolution, duration && duration + ' 秒'].filter(Boolean).join(' · ');
}

function showResult(record, scroll = false) {
  selectedId = record.id;
  $('#result').hidden = false;
  $('#download').href = record.videoUrl + '?download=1';
  $('#result-meta').textContent = describe(record);
  player.onerror = () => notify('预览失败，请刷新页面或下载后播放。');
  player.onloadedmetadata = () => {
    $('#result-meta').textContent = describe(record, player);
    if (scroll) $('#result').scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  player.src = record.videoUrl;
}

async function readResponse(response) {
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.message || '请检查网络和登录状态，刷新页面后核对任务。');
  return data;
}

function renderHistory() {
  const list = $('#history-list');
  list.replaceChildren();
  for (const record of records) {
    const button = document.createElement('button');
    button.className = 'record';
    const text = document.createElement('span');
    text.textContent = record.title;
    const meta = document.createElement('small');
    meta.textContent = describe(record);
    text.append(meta);
    if (record.videoUrl) {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.onloadedmetadata = () => { meta.textContent = describe(record, video); };
      video.src = record.videoUrl;
      button.append(video);
      button.onclick = () => {
        notify();
        $('#history-dialog').close();
        showResult(record, true);
      };
    } else {
      const state = document.createElement('span');
      state.className = 'record-state ' + record.status;
      state.textContent = { analyzing: '分析中', submitting: '提交中', queued: '排队中',
        generating: '生成中', saving: '保存中', failed: record.canResume ? '继续查询' : '未完成' }[record.status];
      button.append(state);
      if (record.error) {
        const detail = document.createElement('small');
        detail.className = 'reason';
        detail.textContent = record.error;
        text.append(detail);
      }
      if (record.canResume) button.onclick = () => {
        $('#history-dialog').close();
        void submit('/api/videos/' + encodeURIComponent(record.id) + '/resume');
      };
      else button.disabled = true;
    }
    button.append(text);
    list.append(button);
  }
}

function display(recordsNow) {
  const changed = JSON.stringify(recordsNow) !== JSON.stringify(records);
  const finished = recordsNow.find(job => job.status === 'completed' &&
    records.some(prev => prev.id === job.id && prev.status !== 'completed'));
  records = recordsNow;
  const pending = records.filter(r => stages[r.status]);
  const active = pending.find(r => r.status !== 'queued') || pending[0];
  setStage(active?.status, active?.time, pending.length);
  const latest = records.find(job => job.videoUrl);
  if (finished && player.paused) showResult(finished, true);
  else if (latest && !selectedId) showResult(latest);

  const failure = records[0]?.status === 'failed' ? records[0] : null;
  $('#failure').hidden = !failure;
  if (failure) {
    $('#failure span').textContent = failure.error;
    $('#resume').hidden = !failure.canResume;
    $('#resume').onclick = () => submit('/api/videos/' + encodeURIComponent(failure.id) + '/resume');
  }
  if (changed && $('#history-dialog').open) renderHistory();
  return pending.length > 0;
}

// 以服务端的记录为准，关闭标签页、切换浏览器或重启后都能恢复。
async function refresh() {
  const current = ++revision;
  clearTimeout(timer);
  let delay = 2500;
  try {
    const response = await fetch('/api/videos', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    const jobs = await readResponse(response);
    if (current !== revision) return;
    if (!display(jobs)) delay = 30000;
  } catch {
    if (current !== revision) return;
    setStage('reconnecting', startedAt);
  }
  timer = setTimeout(refresh, delay);
}

function mediaReady(media, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(false), 20000);
    const loaded = () => done(true);
    const failed = () => done(false);
    function done(ok) {
      clearTimeout(timer);
      media.removeEventListener(event, loaded);
      media.removeEventListener('error', failed);
      if (ok) resolve();
      else reject(new Error('浏览器无法读取该视频，请使用 H.264 编码的 MP4。'));
    }
    media.addEventListener(event, loaded);
    media.addEventListener('error', failed);
  });
}

// 仅将压缩画面交给分析模型，千问收到完整原文件。
async function prepare(file) {
  const video = file.type.startsWith('video/');
  const media = document.createElement(video ? 'video' : 'img');
  const blob = URL.createObjectURL(file);
  try {
    if (video) {
      media.muted = true;
      media.playsInline = true;
      media.preload = 'auto';
      const ready = mediaReady(media, 'loadedmetadata');
      media.src = blob;
      await ready;
      if (!(media.duration >= 2 && media.duration <= 45.1)) throw new Error('请选择 2–45 秒的视频。');
    } else {
      media.src = blob;
      await media.decode().catch(() => { throw new Error('无法读取图片，请检查文件格式。'); });
    }
    const w = media.videoWidth || media.naturalWidth;
    const h = media.videoHeight || media.naturalHeight;
    const max = video ? 4096 : 8000;
    if (!w || !h || Math.min(w,h) < 240 || Math.max(w,h) > max) throw new Error('素材单边尺寸需要在 240–' + max + ' 像素之间。');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 960 / Math.max(w,h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const context = canvas.getContext('2d');
    const frames = [];
    for (const fraction of video ? [.08,.36,.64,.92] : [0]) {
      if (video) {
        const seek = mediaReady(media, 'seeked');
        media.currentTime = media.duration * fraction;
        await seek;
      }
      context.drawImage(media, 0, 0, canvas.width, canvas.height);
      const frame = canvas.toDataURL('image/jpeg', .82);
      frames.push(frame.length < 950000 ? frame : canvas.toDataURL('image/jpeg', .6));
    }
    return {type:video ? 'video' : 'image', frames};
  } finally {
    media.removeAttribute('src');
    if (video) media.load();
    URL.revokeObjectURL(blob);
  }
}

let submitting = false;
async function submit(url, data) {
  if (submitting) return;
  submitting = true;
  ++revision;
  clearTimeout(timer);
  notify();
  $('#failure').hidden = true;
  const since = Date.now();
  setStage(data ? 'preparing' : 'queued', since);
  try {
    const headers = { 'x-lightframe': '1' };
    let body;
    if (data) {
      const selected = files.slice();
      const inputs = [];
      for (const file of selected) inputs.push(await prepare(file));
      for (const [i,file] of selected.entries()) {
        setStage('uploading', since);
        const upload = await readResponse(await fetch('/api/materials', { method:'POST', headers, body:file }));
        inputs[i].ref = upload.ref;
      }
      setStage('analyzing', since);
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({...Object.fromEntries(data), duration:Number(data.get('duration')), files:inputs});
    }
    const job = await readResponse(await fetch(url, {method:'POST', headers, body}));
    records = [job, ...records.filter(item => item.id !== job.id)];
    setStage(job.status, job.time);
  } catch (error) {
    notify(error instanceof TypeError ? '连接中断，正在核对云端任务，请勿重复提交。' : error.message);
  } finally {
    submitting = false;
    void refresh();
  }
}

form.onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  const prompt = promptInput.value.trim();
  if (!prompt && !files.length) {
    notify('请先写下视频创意，或上传图片、视频。');
    promptInput.focus();
    return;
  }
  const data = new FormData(form);
  data.set('prompt', prompt);
  await submit('/api/videos', data);
};
promptInput.onkeydown = event => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') form.requestSubmit();
};

$('#help').onclick = () => $('#help-dialog').showModal();
$('#history').onclick = () => {
  renderHistory();
  $('#history-dialog').showModal();
  if (!submitting) void refresh();
};
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.onclick = event => {
    if (event.target === dialog && !dialog.matches(':hover')) dialog.close();
  };
}
window.addEventListener('focus', () => { if (!submitting) void refresh(); });
void refresh();
