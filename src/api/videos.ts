import { getBearerToken, validateJWT } from "../auth";
import { getAssetDiskPath, getAssetURL, getAssetPath } from "./assets";
import { respondWithJSON } from "./json";
import { getVideo, updateVideo } from "../db/videos";

import { type ApiConfig } from "../config";
import type { BunRequest } from "bun";

import { BadRequestError, NotFoundError, UserForbiddenError } from "./errors";

export async function handlerUploadVideo(cfg: ApiConfig, req: BunRequest) {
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

  const MAX_UPLOAD_SIZE = 1 << 30;
  if (file.size > MAX_UPLOAD_SIZE) {
    throw new BadRequestError(
      `Video file exceeds the maximum allowed size of 1GB`,
    );
  }

  const mediaType = file.type;
  if (mediaType !== "video/mp4") {
    throw new BadRequestError("Invalid file type. Only MP4 allowed.");
  }

  const assetPath = getAssetPath(mediaType);
  const assetDiskPath = getAssetDiskPath(cfg, assetPath);
  await Bun.write(assetDiskPath, file);

  try {
    const s3File = cfg.s3Client.file(`${videoId}.mp4`);
    await s3File.write(Bun.file(assetDiskPath), {
      type: mediaType,
    })
  } finally {
    await Bun.file(assetDiskPath).delete();
  }

  video.videoURL = `https://${cfg.s3Bucket}.s3.${cfg.s3Region}.amazonaws.com/${videoId}.mp4`;
  updateVideo(cfg.db, video);

  return respondWithJSON(200, null);
}
