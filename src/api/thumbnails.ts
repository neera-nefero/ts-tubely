import { getBearerToken, validateJWT } from "../auth";
import { respondWithJSON } from "./json";
import { getVideo, updateVideo } from "../db/videos";
import type { ApiConfig } from "../config";
import type { BunRequest } from "bun";
import { BadRequestError, NotFoundError, UserNotAuthenticatedError } from "./errors";

type Thumbnail = {
  data: ArrayBuffer;
  mediaType: string;
};

const videoThumbnails: Map<string, Thumbnail> = new Map();

export async function handlerGetThumbnail(cfg: ApiConfig, req: BunRequest) {
  const { videoId } = req.params as { videoId?: string };
  if (!videoId) {
    throw new BadRequestError("Invalid video ID");
  }

  const video = getVideo(cfg.db, videoId);
  if (!video) {
    throw new NotFoundError("Couldn't find video");
  }

  const thumbnail = videoThumbnails.get(videoId);
  if (!thumbnail) {
    throw new NotFoundError("Thumbnail not found");
  }

  return new Response(thumbnail.data, {
    headers: {
      "Content-Type": thumbnail.mediaType,
      "Cache-Control": "no-store",
    },
  });
}

export async function handlerUploadThumbnail(cfg: ApiConfig, req: BunRequest) {
  const { videoId } = req.params as { videoId?: string };
  if (!videoId) {
    throw new BadRequestError("Invalid video ID");
  }

  const token = getBearerToken(req.headers);
  const userID = validateJWT(token, cfg.jwtSecret);

  console.log("uploading thumbnail for video", videoId, "by user", userID);

  const formData = await req.formData();
  const image = formData.get("thumbnail");

  if (!(image instanceof File)) {
    throw new BadRequestError("Thumbnail format incorrect");
  }

  const MAX_UPLOAD_SIZE = 10 * 1024 * 1024;
  if (image.size > MAX_UPLOAD_SIZE) {
    throw new BadRequestError("Max. file size exceeded");
  }

  const fileType = image.type;
  const fileData = await image.arrayBuffer();
  const video = getVideo(cfg.db, videoId);

  if (!video) {
    throw new UserNotAuthenticatedError("Unauthorized getting the video");
  }

  videoThumbnails.set(video.id, {
    data: fileData,
    mediaType: fileType
  });

  const thumbnailUrl = `http://localhost:${cfg.port}/api/thumbnails/${video.id}`;

  video.thumbnailURL = thumbnailUrl;
  updateVideo(cfg.db, video);

  return respondWithJSON(200, video);
}
