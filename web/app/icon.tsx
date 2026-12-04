import { ImageResponse } from "next/og";

export const size = { width: 48, height: 48 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    <div style={{
      position: "relative", display: "flex", width: "100%", height: "100%",
      backgroundColor: "#171634", border: "1px solid #494278", borderRadius: 13,
      alignItems: "center", justifyContent: "center",
    }}>
      <div style={{
        position: "absolute", top: 16, left: 7, width: 32, height: 14,
        border: "2px solid #b0a2ff", borderRadius: "50%", transform: "rotate(-41deg)",
      }} />
      <div style={{
        position: "absolute", top: 12, left: 14, width: 18, height: 23,
        border: "1px solid #79e8f0", borderRadius: "50%", transform: "rotate(-41deg)",
      }} />
      <div style={{ width: 8, height: 8, borderRadius: "50%", backgroundColor: "#defbff" }} />
      <div style={{ position: "absolute", top: 9, right: 8, width: 5, height: 5, borderRadius: "50%", backgroundColor: "#79e8f0" }} />
    </div>,
    size,
  );
}
