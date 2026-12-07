import { Config, PublishResult } from '../../shared/types';
import { BaseService } from '../../shared/base.service';
import { BrowserManager } from '../browser/browser.manager';
import { ImagePublishService } from './publish-image.service';
import { VideoPublishService } from './publish-video.service';
import type { PublishDeclarations, PublishVisibility } from './publish.types';

export class PublishService extends BaseService {
  private imageService: ImagePublishService;
  private videoService: VideoPublishService;

  constructor(config: Config, browserManager?: BrowserManager) {
    super(config, browserManager);
    this.imageService = new ImagePublishService(config, this.browserManager);
    this.videoService = new VideoPublishService(config, this.browserManager);
  }

  public async publishNote(
    title: string,
    content: string,
    imagePaths: string[],
    tags: string = '',
    browserPath?: string,
    visibility?: PublishVisibility,
    declarations?: PublishDeclarations
  ): Promise<PublishResult> {
    return this.imageService.publishNote(
      title,
      content,
      imagePaths,
      tags,
      browserPath,
      visibility,
      declarations
    );
  }

  public async publishVideo(
    title: string,
    content: string,
    videoPath: string,
    tags: string = '',
    browserPath?: string,
    visibility?: PublishVisibility,
    declarations?: PublishDeclarations
  ): Promise<PublishResult> {
    return this.videoService.publishVideo(
      title,
      content,
      videoPath,
      tags,
      browserPath,
      visibility,
      declarations
    );
  }

  public async publishContent(
    type: 'image' | 'video',
    title: string,
    content: string,
    mediaPaths: string[],
    tags: string = '',
    browserPath?: string,
    visibility?: PublishVisibility,
    declarations?: PublishDeclarations
  ): Promise<PublishResult> {
    if (type === 'image') {
      return this.publishNote(
        title,
        content,
        mediaPaths,
        tags,
        browserPath,
        visibility,
        declarations
      );
    } else {
      return this.publishVideo(
        title,
        content,
        mediaPaths[0],
        tags,
        browserPath,
        visibility,
        declarations
      );
    }
  }
}
