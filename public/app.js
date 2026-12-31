const $ = selector => document.querySelector(selector);
const form = $('#creator');
const promptInput = $('#prompt');
const player = $('#player');
const files = [];
const allowed = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'];
const stages = {
  uploading: '正在提交创意与素材', analyzing: '正在分析创意与素材', submitting: '正在提交视频生成任务',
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
  $('#stage-note').textContent = status === 'reconnecting' ? '正尝试重新连接本地服务，不会重复提交。'
    : status === 'queued' || status === 'generating' || status === 'saving'
      ? '可关闭页面，成片将自动保存到本机。重启服务后会继续查询。'
      : '请稍候，任务状态会自动更新。';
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
  idea.insertAdjacentHTML('beforeend', '<svg aria-hidden="true"><use href="#i-arrow"/></svg>');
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
  $('#download').href = record.videoUrl;
  $('#result-meta').textContent = describe(record);
  player.onerror = () => notify('预览失败，请检查 outputs 中的文件或下载后播放。');
  player.onloadedmetadata = () => {
    $('#result-meta').textContent = describe(record, player);
    if (scroll) $('#result').scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  player.src = record.videoUrl;
}

async function readResponse(response) {
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || '本地请求失败，请检查服务。');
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
    if (!display(jobs)) delay = 15000;
  } catch {
    if (current !== revision) return;
    setStage('reconnecting', startedAt);
  }
  timer = setTimeout(refresh, delay);
}

let submitting = false;
async function submit(url, data) {
  if (submitting) return;
  submitting = true;
  ++revision;
  clearTimeout(timer);
  notify();
  $('#failure').hidden = true;
  setStage(data ? 'uploading' : 'queued', Date.now());
  try {
    const job = await readResponse(await fetch(url, { method: 'POST', body: data }));
    records = [job, ...records.filter(item => item.id !== job.id)];
    setStage(job.status, job.time);
  } catch (error) {
    notify(error instanceof TypeError ? '提交结果未知，正在核对本机任务，请勿重复提交。' : error.message);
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
  for (const file of files) data.append('files', file);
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
