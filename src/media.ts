import { BadRequestException } from '@nestjs/common';
import { imageSize } from 'image-size';
import { execFile } from 'node:child_process';
import { globSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const mb = 1024 * 1024;

// 已打开的终端可能还没有继承 WinGet 安装后新增的用户 PATH。
export function mediaBinary(name: 'ffmpeg' | 'ffprobe') {
  if (process.env.FFMPEG_BIN_DIR) return join(process.env.FFMPEG_BIN_DIR, name + (process.platform === 'win32' ? '.exe' : ''));
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const cwd = join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    const [binary] = globSync('Gyan.FFmpeg_*/ffmpeg-*/bin/' + name + '.exe', { cwd });
    if (binary) return join(cwd, binary);
  }
  return name;
}

export const extensions: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/quicktime': 'mov',
};

export function validateMedia(files: Express.Multer.File[]) {
  if (files.filter(f => f.mimetype.startsWith('video/')).length > 1) {
    throw new BadRequestException('每次最多使用一段参考视频。');
  }
  for (const file of files) {
    if (!Object.hasOwn(extensions, file.mimetype)) {
      throw new BadRequestException('请使用 JPG、PNG、WebP 图片或 MP4、MOV 视频。');
    }
    if (file.mimetype.startsWith('video/')) {
      if (file.buffer.toString('ascii', 4, 8) !== 'ftyp') throw new BadRequestException('视频格式无效。');
      continue;
    }
    if (file.size > 10 * mb) throw new BadRequestException('单张图片不能超过 10 MB。');
    let image;
    try {
      image = imageSize(file.buffer);
    } catch {
      throw new BadRequestException('无法读取图片，请检查文件。');
    }
    if (image.type !== extensions[file.mimetype]) throw new BadRequestException('图片内容与格式不匹配。');
    const shorter = Math.min(image.width, image.height);
    const longer = Math.max(image.width, image.height);
    if (shorter < 240 || longer > 8000 || longer > 8 * shorter) {
      throw new BadRequestException('图片单边需为 240–8000 像素，长短边比不能超过 8。');
    }
  }
}

export function dataUrl(file: Express.Multer.File) {
  return 'data:' + file.mimetype + ';base64,' + file.buffer.toString('base64');
}

// 只把按时间排列的缩略帧送给视觉模型，HappyWan 单独接收原片。
export async function sampleVideo(buffer: Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'lightframe-'));
  const path = join(dir, 'input.mp4');
  const options = { timeout: 45000, windowsHide: true };
  const input = ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov'];
  try {
    await writeFile(path, buffer);
    const { stdout } = await run(mediaBinary('ffprobe'), [
      ...input, '-select_streams', 'v:0', '-show_entries',
      'format=duration:stream=width,height,codec_name,avg_frame_rate', '-of', 'json', path,
    ], options);
    const info = JSON.parse(stdout);
    const seconds = Number(info.format?.duration);
    const video = info.streams?.[0];
    if (!video || !Number.isFinite(seconds) || seconds < 2 || seconds > 45) {
      throw new MediaError('请上传时长为 2–45 秒的视频。');
    }
    const [count, unit] = video.avg_frame_rate.split('/').map(Number);
    const fps = count / unit;
    const { width, height, codec_name } = video;
    if (!['h264', 'hevc'].includes(codec_name) || !Number.isFinite(fps) || fps < 23.97 || fps > 60.01 ||
        Math.min(width, height) < 240 || Math.max(width, height) > 4096 ||
        Math.max(width, height) > Math.min(width, height) * 8) {
      throw new MediaError('参考视频需为 H.264 或 H.265，24–60 帧/秒，单边 240–4096 像素，长短边比不超过 8。');
    }
    await run(mediaBinary('ffmpeg'), [
      '-nostdin', ...input, '-i', path, '-map', '0:v:0', '-frames:v', '4',
      '-vf', 'fps=4/' + seconds + ',scale=768:768:force_original_aspect_ratio=decrease',
      '-q:v', '3', join(dir, 'frame-%d.jpg'),
    ], options);
    const names = (await readdir(dir)).filter(f => f.endsWith('.jpg')).sort();
    if (!names.length) throw new MediaError('未能读取视频画面，请更换素材。');
    return await Promise.all(names.map(async name =>
      'data:image/jpeg;base64,' + await readFile(join(dir, name), 'base64')));
  } catch (error) {
    if (error instanceof MediaError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new MediaError('找不到视频工具，请安装 FFmpeg 和 ffprobe，或在 .env.local 指定 FFMPEG_BIN_DIR 后重启。');
    }
    throw new MediaError('无法读取视频，请检查文件是否损坏或尝试转为 H.264 MP4。');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export class MediaError extends Error {}
