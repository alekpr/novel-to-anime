import mongoose from "mongoose";
import { Character } from "../models/Character.js";
import { config } from "./index.js";

export async function connectDb(): Promise<void> {
  await mongoose.connect(config.mongoUri);
  const mergedTargets = await Character.distinct("mergedInto", { status: "merged", mergedInto: { $ne: null } });
  if (mergedTargets.length) await Character.updateMany(
    { _id: { $in: mergedTargets }, status: { $ne: "merged" }, singleImageReference: { $ne: true } },
    { $set: { singleImageReference: true } },
  );
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}
