import crypto from "crypto";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";

function config() {
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    throw new AppError("Profile image uploads are temporarily unavailable.", 503, "UPLOADS_NOT_CONFIGURED");
  }
  return { cloudName: env.CLOUDINARY_CLOUD_NAME, apiKey: env.CLOUDINARY_API_KEY, apiSecret: env.CLOUDINARY_API_SECRET };
}
function signature(params: Record<string, string>, secret: string) {
  const canonical = Object.keys(params).sort().map((key) => key + "=" + params[key]).join("&");
  return crypto.createHash("sha1").update(canonical + secret).digest("hex");
}
export const cloudinaryService = {
  createAvatarUpload(userId: string) {
    const c = config();
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const folder = "max-auth/avatars/" + userId;
    const publicId = "profile";
    const params = { folder, overwrite: "true", public_id: publicId, timestamp };
    return {
      cloudName: c.cloudName,
      apiKey: c.apiKey,
      uploadUrl: "https://api.cloudinary.com/v1_1/" + c.cloudName + "/image/upload",
      folder,
      publicId,
      signature: signature(params, c.apiSecret),
      timestamp: Number(timestamp),
      uploadParams: params,
      maxBytes: 5 * 1024 * 1024,
      allowedFormats: ["jpg", "jpeg", "png", "webp", "avif"]
    };
  },
  createSpotlightUpload(userId: string, entityPublicId: string) {
    const c = config();
    const safeEntityId = entityPublicId.trim();
    if (!/^MX-[A-Z0-9-]{4,64}$/i.test(safeEntityId)) throw AppError.badRequest("Invalid Spotlight entity identifier.");
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const folder = "max-spotlight/" + safeEntityId + "/" + userId;
    const publicId = "image-" + crypto.randomBytes(10).toString("hex");
    const params = { folder, overwrite: "false", public_id: publicId, timestamp };
    return {
      cloudName: c.cloudName,
      apiKey: c.apiKey,
      uploadUrl: "https://api.cloudinary.com/v1_1/" + c.cloudName + "/image/upload",
      folder,
      publicId,
      signature: signature(params, c.apiSecret),
      timestamp: Number(timestamp),
      uploadParams: params,
      maxBytes: 10 * 1024 * 1024,
      allowedFormats: ["jpg", "jpeg", "png", "webp", "avif"]
    };
  },
  createSchoolLogoUpload(schoolId: string) {
    const c = config();
    if (!/^[0-9a-f-]{36}$/i.test(schoolId)) throw AppError.badRequest("Invalid school identifier.");
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const publicId = "max-auth/schools/" + schoolId + "/logo";
    const params = { overwrite: "true", public_id: publicId, timestamp };
    return {
      cloudName: c.cloudName,
      apiKey: c.apiKey,
      uploadUrl: "https://api.cloudinary.com/v1_1/" + c.cloudName + "/image/upload",
      publicId,
      signature: signature(params, c.apiSecret),
      timestamp: Number(timestamp),
      uploadParams: params,
      maxBytes: 5 * 1024 * 1024,
      allowedFormats: ["jpg", "jpeg", "png", "webp", "avif"]
    };
  },
  async verifySchoolLogoUpload(schoolId: string, input: { publicId: string; version: number; signature: string }) {
    const c = config();
    const expectedPublicId = "max-auth/schools/" + schoolId + "/logo";
    if (!/^[0-9a-f-]{36}$/i.test(schoolId) || input.publicId !== expectedPublicId || !Number.isSafeInteger(input.version) || input.version < 1) {
      throw AppError.badRequest("The uploaded image does not match this school logo.");
    }
    const expected = signature({ public_id: input.publicId, version: String(input.version) }, c.apiSecret);
    const actual = Buffer.from(input.signature, "hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    if (actual.length !== expectedBuffer.length || !crypto.timingSafeEqual(actual, expectedBuffer)) {
      throw AppError.badRequest("Cloudinary could not verify the uploaded school logo.");
    }
    const encodedId = input.publicId.split("/").map(encodeURIComponent).join("/");
    const response = await fetch("https://api.cloudinary.com/v1_1/" + encodeURIComponent(c.cloudName) + "/resources/image/upload/" + encodedId, {
      headers: { Authorization: "Basic " + Buffer.from(c.apiKey + ":" + c.apiSecret).toString("base64"), Accept: "application/json" },
      signal: AbortSignal.timeout(15000)
    });
    const payload = await response.json().catch(() => ({})) as { public_id?: string; version?: number; format?: string; bytes?: number; width?: number; height?: number; error?: { message?: string } };
    if (!response.ok || payload.public_id !== input.publicId || !payload.version || !payload.format || !payload.bytes) {
      throw new AppError(payload.error?.message || "Cloudinary could not verify the uploaded school logo.", 502, "SCHOOL_LOGO_ASSET_LOOKUP_FAILED");
    }
    const format = String(payload.format).toLowerCase();
    const bytes = Number(payload.bytes);
    const width = Number(payload.width || 0);
    const height = Number(payload.height || 0);
    if (bytes > 5 * 1024 * 1024 || !["jpg", "jpeg", "png", "webp", "avif"].includes(format)) {
      throw AppError.badRequest("School logos must be JPG, PNG, WebP or AVIF images under 5 MB.");
    }
    if (width < 64 || height < 64 || width > 5000 || height > 5000) {
      throw AppError.badRequest("School logos must be between 64 and 5,000 pixels in each dimension.");
    }
    const logoUrl = "https://res.cloudinary.com/" + encodeURIComponent(c.cloudName) + "/image/upload/f_auto,q_auto,w_512,h_512,c_fit/v" + payload.version + "/" + encodedId;
    return { logoUrl, publicId: input.publicId, version: Number(payload.version), format, bytes, width, height };
  },
  async deleteSchoolLogo(schoolId: string, publicId: string) {
    const c = config();
    if (!/^[0-9a-f-]{36}$/i.test(schoolId) || publicId !== "max-auth/schools/" + schoolId + "/logo") {
      throw AppError.badRequest("Invalid school logo asset.");
    }
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const invalidate = "true";
    const type = "upload";
    const params = { invalidate, public_id: publicId, timestamp, type };
    const body = new URLSearchParams({ ...params, api_key: c.apiKey, signature: signature(params, c.apiSecret) });
    const response = await fetch("https://api.cloudinary.com/v1_1/" + encodeURIComponent(c.cloudName) + "/image/destroy", {
      method: "POST",
      headers: { Authorization: "Basic " + Buffer.from(c.apiKey + ":" + c.apiSecret).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(15000)
    });
    const payload = await response.json().catch(() => ({})) as { result?: string; error?: { message?: string } };
    if (!response.ok || (payload.result !== "ok" && payload.result !== "not found")) {
      throw new AppError(payload.error?.message || "Cloudinary could not remove the school logo.", 502, "SCHOOL_LOGO_DELETE_FAILED");
    }
    return { deleted: true };
  },
  getAvatarUrl(userId: string, publicId: string) {
    const c = config();
    if (publicId !== "max-auth/avatars/" + userId + "/profile") {
      throw AppError.badRequest("Invalid profile image asset.");
    }
    return "https://res.cloudinary.com/" + c.cloudName + "/image/upload/f_auto,q_auto,c_fill,g_face,w_512,h_512/" + publicId;
  }
};
