import { type TaskResponseError, uploadTaskFile } from "#app/api.js";
import { directionalValue, localizedError } from "#app/localization.js";
import type { ComposerSubmission } from "#app/pages/(task-workspace)/components/(conversation)/composer.js";
import {
  promptWithAttachedFiles,
  uploadFileNames,
  uploadFolderName,
  uploadPath,
} from "./upload/paths.js";
import { copy } from "./upload.locale.js";

type Attachment = ComposerSubmission["attachments"][number];

interface UploadFile {
  attachment: Attachment;
  name: string;
  path: string;
  size: number;
  loaded: number;
  done: boolean;
}

/** The files of one prompt, in attachment order and in their own folder. */
export class PromptUpload {
  readonly folder = uploadFolderName();
  readonly text: string;
  readonly paths: string[];
  readonly imagePaths: string[];
  private readonly files: UploadFile[];
  private readonly controller = new AbortController();

  readonly workspaceId?: string;
  constructor(prompt: string, attachments: Attachment[], workspaceId?: string) {
    this.workspaceId = workspaceId;
    const names = uploadFileNames(
      attachments.map((attachment) => attachment.name),
    );
    this.files = attachments.map((attachment, index) => ({
      attachment,
      name: names[index],
      path: uploadPath(this.folder, names[index]),
      size: attachment.size ?? attachment.file?.size ?? 0,
      loaded: 0,
      done: false,
    }));
    this.paths = this.files.map((file) => file.path);
    this.imagePaths = this.files
      .filter((file) => file.attachment.imageInput)
      .map((file) => file.path);
    this.text = promptWithAttachedFiles(prompt, this.paths);
  }

  // A file's completion must still belong to this submission before the next
  // file can start. Byte counts only update the progress of the current file.
  async send(
    taskId: string,
    onProgress: (progress: PromptUpload["progress"]) => void,
    onFileUploaded: (last: boolean) => boolean,
  ) {
    const { signal } = this.controller;
    for (const [index, file] of this.files.entries()) {
      try {
        await uploadTaskFile(
          taskId,
          this.folder,
          file.name,
          file.attachment.file,
          {
            signal,
            workspaceId: this.workspaceId,
            onProgress: (loaded) => {
              if (signal.aborted || file.done) return;
              file.loaded = Math.min(loaded, file.size);
              onProgress(this.progress);
            },
          },
        );
      } catch (error) {
        const cause = error as TaskResponseError | null;
        const failure: TaskResponseError = localizedError(
          copy.couldNotUploadNameReason,
          {
            name: directionalValue(file.name),
            reason: String(cause?.message ?? error),
          },
        );
        failure.code = cause?.code;
        failure.status = cause?.status;
        throw failure;
      }
      file.done = true;
      file.loaded = file.size;
      if (!onFileUploaded(index === this.files.length - 1)) return false;
    }
    return true;
  }

  stop() {
    this.controller.abort();
  }

  get lines() {
    return this.files.map(({ path, done }) => ({ path, done }));
  }

  get progress() {
    const total = this.files.reduce((sum, file) => sum + file.size, 0);
    const loaded = this.files.reduce((sum, file) => sum + file.loaded, 0);
    const fraction = total
      ? loaded / total
      : this.files.filter((file) => file.done).length / this.files.length;
    return {
      percent: Math.floor(fraction * 100),
      lines: this.files.map((file) =>
        file.done ? 1 : file.size ? file.loaded / file.size : 0,
      ),
    };
  }
}
