import { createReadStream } from "node:fs";
import { Buffer } from "node:buffer";
import { mkdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { isObjectIdOrHexString } from "mongoose";
import { Asset } from "../models/Asset.js";
import { Project } from "../models/Project.js";
import { MAX_REFERENCE_IMAGE_BYTES, supportedReferenceImage } from "../utils/videoClipInputs.js";
import { projectReferenceImagesDir, projectStoragePath, projectStorageRelative } from "../utils/projectStorage.js";

const referenceDir = (projectId: string) => projectReferenceImagesDir(projectId);
const allowedMime: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

type ReferenceAsset = {
  _id: unknown; projectId: unknown; resourceKey: string; originalName: string; mimeType: string;
  sizeBytes?: number | null; checksum?: string | null; updatedAt?: Date | null; storageKey?: string | null;
};

function responseAsset(asset: ReferenceAsset) {
  return {
    id: String(asset._id),
    projectId: String(asset.projectId),
    key: asset.resourceKey,
    name: asset.originalName,
    mimeType: asset.mimeType,
    size: asset.sizeBytes,
    checksum: asset.checksum,
    url: `/api/projects/${asset.projectId}/reference-images/${asset._id}/file`,
    updatedAt: asset.updatedAt,
  };
}

export async function referenceImageRoutes(app: FastifyInstance) {
  app.addContentTypeParser(/^multipart\/form-data\b/i, { parseAs: "buffer", bodyLimit: MAX_REFERENCE_IMAGE_BYTES + 100_000 }, (_req, body, done) => done(null, body));

  app.get("/projects/:id/reference-images", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isObjectIdOrHexString(id)) return reply.code(400).send({ error: "รหัสโปรเจกต์ไม่ถูกต้อง" });
    if (!await Project.exists({ _id: id })) return reply.code(404).send({ error: "ไม่พบโปรเจกต์" });
    const assets = await Asset.find({ projectId: id, purpose: "reference_image" }).sort({ updatedAt: -1 }).lean();
    return assets.map(responseAsset);
  });

  app.post("/projects/:id/reference-images", { bodyLimit: MAX_REFERENCE_IMAGE_BYTES + 100_000 }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isObjectIdOrHexString(id)) return reply.code(400).send({ error: "รหัสโปรเจกต์ไม่ถูกต้อง" });
    if (!await Project.exists({ _id: id })) return reply.code(404).send({ error: "ไม่พบโปรเจกต์" });
    if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ error: "กรุณาแนบไฟล์ภาพ" });
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(req.body), { headers: { "Content-Type": req.headers["content-type"] ?? "" } }).formData();
    } catch {
      return reply.code(400).send({ error: "อ่านไฟล์ภาพไม่สำเร็จ" });
    }
    const key = form.get("key");
    const file = form.get("image");
    if (typeof key !== "string" || !key.trim() || key.length > 1_000) return reply.code(400).send({ error: "กรุณาระบุ resource key" });
    if (!file || typeof file === "string") return reply.code(400).send({ error: "กรุณาแนบไฟล์ภาพในฟิลด์ image" });
    if (!supportedReferenceImage(file.name, file.size)) return reply.code(422).send({ error: "ใช้ไฟล์ PNG, JPG หรือ WebP ขนาดไม่เกิน 10 MB" });

    const resourceKey = key.trim();
    const ext = path.extname(file.name).slice(1).toLowerCase();
    const filename = `${createHash("sha256").update(resourceKey).digest("hex").slice(0, 32)}.${ext}`;
    const storageKey = projectStorageRelative(id, "images", "references", filename);
    const destination = projectStoragePath(storageKey);
    const partial = `${destination}.partial`;
    const bytes = Buffer.from(await file.arrayBuffer());
    const old = await Asset.findOne({ projectId: id, purpose: "reference_image", resourceKey }).lean();
    try {
      await mkdir(referenceDir(id), { recursive: true });
      await writeFile(partial, bytes);
      await rename(partial, destination);
      if (old?.storageKey && old.storageKey !== storageKey) {
        await unlink(projectStoragePath(old.storageKey)).catch(() => {});
      }
      const asset = await Asset.findOneAndUpdate(
        { projectId: id, purpose: "reference_image", resourceKey },
        { $set: {
          type: "image", purpose: "reference_image", storageKey, resourceKey,
          originalName: file.name, mimeType: allowedMime[ext] ?? file.type,
          checksum: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length,
          approved: true, isPrimary: true,
        } },
        { upsert: true, new: true, runValidators: true },
      );
      return reply.code(old ? 200 : 201).send(responseAsset(asset));
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {});
      req.log.error({ err: error, projectId: id }, "Could not save reference image");
      return reply.code(500).send({ error: "บันทึกภาพอ้างอิงไม่สำเร็จ" });
    }
  });

  app.get("/projects/:projectId/reference-images/:assetId/file", async (req, reply) => {
    const { projectId, assetId } = req.params as { projectId: string; assetId: string };
    if (!isObjectIdOrHexString(projectId) || !isObjectIdOrHexString(assetId)) return reply.code(400).send({ error: "รหัส resource ไม่ถูกต้อง" });
    const asset = await Asset.findOne({ _id: assetId, projectId, purpose: "reference_image" }).lean();
    if (!asset?.storageKey) return reply.code(404).send({ error: "ไม่พบภาพอ้างอิง" });
    const filename = projectStoragePath(asset.storageKey);
    try {
      const info = await stat(filename);
      reply.header("Content-Type", asset.mimeType || "application/octet-stream");
      reply.header("Content-Length", info.size);
      reply.header("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(asset.originalName || "reference-image")}`);
      return reply.send(createReadStream(filename));
    } catch {
      return reply.code(404).send({ error: "ไม่พบไฟล์ภาพอ้างอิง" });
    }
  });

  app.delete("/projects/:projectId/reference-images/:assetId", async (req, reply) => {
    const { projectId, assetId } = req.params as { projectId: string; assetId: string };
    if (!isObjectIdOrHexString(projectId) || !isObjectIdOrHexString(assetId)) return reply.code(400).send({ error: "รหัส resource ไม่ถูกต้อง" });
    const asset = await Asset.findOneAndDelete({ _id: assetId, projectId, purpose: "reference_image" }).lean();
    if (!asset) return reply.code(404).send({ error: "ไม่พบภาพอ้างอิง" });
    if (asset.storageKey) await unlink(projectStoragePath(asset.storageKey)).catch(() => {});
    return { deleted: true };
  });
}
