/**
 * Publishing-related types for XHS MCP Server
 */

import { PublishResult } from '../../shared/types';

export const PUBLISH_VISIBILITY_LABELS = {
  public: '公开可见',
  private: '仅自己可见',
  friends: '仅互关好友可见',
} as const;

export type PublishVisibility = keyof typeof PUBLISH_VISIBILITY_LABELS;

export interface PublishDeclarations {
  original?: boolean;
  aiGenerated?: boolean;
}

export interface PublishFormOptions {
  tags?: string;
  browserPath?: string;
  visibility?: PublishVisibility;
  declarations?: PublishDeclarations;
}

export interface PublishServiceConfig {
  config: any; // Will be properly typed when we import Config
}

export interface PublishOptions {
  title: string;
  note: string;
  imagePaths: string[];
  tags?: string;
  browserPath?: string;
}

export interface ImageValidationResult {
  valid: boolean;
  resolvedPath: string;
  originalPath: string;
  error?: string;
}

export interface UploadTabInfo {
  text: string;
  selector: string;
}

export interface VideoPublishOptions {
  title: string;
  content: string;
  videoPath: string;
  tags?: string;
  browserPath?: string;
}

export interface VideoValidationResult {
  valid: boolean;
  resolvedPath: string;
  originalPath: string;
  error?: string;
}
