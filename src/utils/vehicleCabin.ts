export const vehicleCabinDirections = {
  front: "The vehicle is right-hand drive. Seen straight through the windshield from the front, the driver and steering wheel are together on screen left, separated from the front passenger seat on screen right by the center console or dashboard centerline.",
  rear: "The vehicle is right-hand drive. Seen from behind looking forward, the driver and steering wheel are together on screen right, separated from the front passenger seat on screen left by the center console or dashboard centerline.",
  "driver-side-near": "The vehicle is right-hand drive. The camera is on the vehicle's right, on the driver's side. The driver and steering wheel are on the near side of the cabin centerline; the front passenger seat is across it on the far side.",
  "driver-side-far": "The vehicle is right-hand drive. The camera is on the vehicle's left, beside the front passenger seat. Keep a visible passenger-side edge and the center console or dashboard centerline between the camera and the driver. The driver and steering wheel sit together across that line, on the far side, clear of the near foreground.",
  "vehicle-relative": "The vehicle is right-hand drive. The driver and steering wheel are on the vehicle's own right; the front passenger seat is on its own left.",
} as const;

export type VehicleCabinView = keyof typeof vehicleCabinDirections;

export function explicitVehicleCabinView(camera?: string): VehicleCabinView | undefined {
  if (!camera) return;
  if (/(?:ด้านหน้า|หน้ากึ่งกลาง)(?:ของ)?รถ[^\n.!?]{0,70}(?:กระจกบังลม|กระจกหน้า)|\b(?:in front of the (?:car|van|vehicle)|from the front of the (?:car|van|vehicle))[^.!?]{0,80}\b(?:through|into)\b[^.!?]{0,35}\bwindshield\b/iu.test(camera)) return "front";
  if (/(?:จากหลังเบาะคู่หน้า|จากเบาะหลัง|ด้านท้ายรถ[^\n.!?]{0,35}มองไปข้างหน้า)|\b(?:from the back seat|from behind the front seats)\b/iu.test(camera)) return "rear";
  if (/จากฝั่ง(?:ประตู|เบาะ)ผู้โดยสาร|\bfrom the (?:front )?passenger(?:'s)? (?:side|seat)\b/iu.test(camera)) return "driver-side-far";
  if (/จากฝั่ง(?:ประตู|เบาะ)คนขับ|\bfrom the driver(?:'s)? side\b/iu.test(camera)) return "driver-side-near";
}
