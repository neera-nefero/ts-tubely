import { rm } from "fs/promises";
import path from "path";
import { getBearerToken, validateJWT } from "../auth";
import { getVideo, updateVideo, type Video } from "../db/videos";
import { respondWithJSON } from "./json";
import { uploadVideoToS3 } from "../s3";
import { BadRequestError, NotFoundError, UserForbiddenError } from "./errors";

import { type ApiConfig } from "../config";
import { file, S3Client, type BunRequest } from "bun";

export async function handlerUploadVideo(cfg: ApiConfig, req: BunRequest) {
  const MAX_UPLOAD_SIZE = 1 << 30;

  const { videoId } = req.params as { videoId?: string };
  if (!videoId) {
    throw new BadRequestError("Invalid video ID");
  }

  const token = getBearerToken(req.headers);
  const userID = validateJWT(token, cfg.jwtSecret);

  const video = getVideo(cfg.db, videoId);
  if (!video) {
    throw new NotFoundError("Couldn't find video");
  }
  if (video.userID !== userID) {
    throw new UserForbiddenError("Not authorized to update this video");
  }

  const formData = await req.formData();
  const file = formData.get("video");
  if (!(file instanceof File)) {
    throw new BadRequestError("Video file missing");
  }
  if (file.size > MAX_UPLOAD_SIZE) {
    throw new BadRequestError("File exceeds size limit (1GB)");
  }
  if (file.type !== "video/mp4") {
    throw new BadRequestError("Invalid file type, only MP4 is allowed");
  }

  const tempFilePath = path.join("/tmp", `${videoId}.mp4`);
  await Bun.write(tempFilePath, file);
  const processedFilePath = await processVideoForFastStart(tempFilePath);

  const videoAspectRatio = await getVideoAspectRatio(processedFilePath);

  let key = `${videoAspectRatio}/${videoId}.mp4`;
  await uploadVideoToS3(cfg, key, processedFilePath, "video/mp4");

  const videoURL = `${key}`;
  video.videoURL = videoURL;
  updateVideo(cfg.db, video);
  dbVideoToSignedVideo(cfg, video);

  await Promise.all([rm(tempFilePath, { force: true })]);
  await Promise.all([rm(processedFilePath, { force: true })]);

  return respondWithJSON(200, video);
}

async function getVideoAspectRatio(filePath: string) {
  const proc = Bun.spawn(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", filePath], { stdout: "pipe", stderr: "pipe" });

  const stdoutText = await new Response(proc.stdout).text();
  const stderrText = await new Response(proc.stderr).text();

  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`command failed: ${stderrText}`);
  }

  const procResp = JSON.parse(stdoutText);

  const width = procResp.streams[0].width;
  const height = procResp.streams[0].height;
  return classify(width, height);
}

async function processVideoForFastStart(inputFilePath: string) {
  const processedFilePath = `${inputFilePath}.processed`;
  const proc = Bun.spawn(["ffmpeg", "-i", inputFilePath, "-movflags", "faststart", "-map_metadata", "0", "-codec", "copy", "-f", "mp4", processedFilePath], { stderr: "pipe" });

  const stderrText = await new Response(proc.stderr).text();

  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`command failed: ${stderrText}`);
  }

  return processedFilePath;
}

function classify(width: number, height: number) {
  const portraitTarget = 9 / 16;
  const landscapeTarget = 16 / 9;
  const ratio = width / height;
  const tolerance = 0.05;

  if (Math.abs(ratio - portraitTarget) < tolerance) return "portrait";
  if (Math.abs(ratio - landscapeTarget) < tolerance) return "landscape";
  return "other";
}

function generatePresignedURL(cfg: ApiConfig, key: string, expireTime: number) {
  return cfg.s3Client.presign(key, { expiresIn: expireTime });
}

export function dbVideoToSignedVideo(cfg: ApiConfig, video: Video) {
  if (!video.videoURL) {
    throw new Error("Video URL missing");
  }
  const videoUrl = video.videoURL;
  video.videoURL = generatePresignedURL(cfg, videoUrl, 300);
  return video;
}