import {
  BadRequestException, Body, Controller, Get, HttpCode, Param, Post,
  UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { checkSettings, settings } from './settings';
import { validateMedia } from './media';
import { VideoService } from './video.service';

@Controller('api/videos')
export class VideoController {
  constructor(private readonly videos: VideoService) {}

  @Get('options')
  options() {
    return {
      analysisProvider: settings.analysis.provider,
      analysisHost: URL.parse(settings.analysis.base)?.hostname,
      analysisModel: settings.analysis.model,
      videoFormat: settings.video.format,
    };
  }

  @Post()
  @HttpCode(202)
  @UseInterceptors(FilesInterceptor('files', 4, {
    limits: { fileSize: 50 * 1024 * 1024, fields: 4, fieldSize: 8192 },
  }))
  create(@Body() body: Record<string, unknown> = {}, @UploadedFiles() files: Express.Multer.File[] = []) {
    const { prompt = '', ratio = '16:9', duration = '4', resolution = '720P' } = body;
    if (typeof prompt !== 'string' || prompt.length > 2000 || (!prompt.trim() && !files.length)) {
      throw new BadRequestException('请输入 2000 字以内的创意描述，或上传图片、视频。');
    }
    const durations = settings.video.format === 'happywan' ? [2, 4, 8, 12] : [4, 8, 12];
    if (typeof ratio !== 'string' || !['16:9', '9:16', '1:1'].includes(ratio) ||
        typeof resolution !== 'string' || !['480P', '720P', '1080P'].includes(resolution) ||
        !['number', 'string'].includes(typeof duration) || !durations.includes(Number(duration))) {
      throw new BadRequestException('画幅、清晰度或时长无效。');
    }
    validateMedia(files);
    checkSettings();
    return this.videos.create({ prompt: prompt.trim(), ratio, resolution, duration: Number(duration) }, files);
  }

  @Get()
  list() {
    return this.videos.list();
  }

  @Post(':id/resume')
  @HttpCode(202)
  resume(@Param('id') id: string) {
    return this.videos.resume(id);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.videos.get(id);
  }
}
