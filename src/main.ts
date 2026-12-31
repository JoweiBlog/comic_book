import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { resolve } from 'node:path';
import { AppModule } from './app.module';

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.disable('x-powered-by');
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
    // 避免其他站点通过浏览器向本地模型服务提交付费任务。
    if (req.method === 'POST' && req.headers.origin &&
        req.headers.origin !== 'http://' + req.headers.host) {
      return res.status(403).json({ message: '请从本地创作页提交任务。' });
    }
    next();
  });
  app.useStaticAssets(resolve('public'));
  app.useStaticAssets(resolve('outputs'), { prefix: '/outputs/' });
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  void createApp().then(async app => {
    await app.listen(port, '127.0.0.1');
    console.log('光帧已启动  http://127.0.0.1:' + port);
  });
}
