"use client";

import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";

export default function RegistrationQrCode({
  url,
  slug,
}: Readonly<{
  url: string;
  slug: string;
}>) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !url) return;
    let active = true;
    void QRCode.toCanvas(canvas, url, {
      width: 140,
      margin: 2,
      errorCorrectionLevel: "Q",
      color: { dark: "#000000", light: "#ffffff" },
    }).catch(() => {
      if (active) setError("Could not render QR code.");
    });
    return () => {
      active = false;
    };
  }, [url]);

  async function handleDownloadPng() {
    if (!url || downloading) return;
    setDownloading(true);
    setError(null);
    try {
      // 1024x1024 with 4-module quiet zone and Q (25%) error correction so
      // WeChat Official Account article compression still scans cleanly.
      const dataUrl = await QRCode.toDataURL(url, {
        width: 1024,
        margin: 4,
        errorCorrectionLevel: "Q",
        color: { dark: "#000000", light: "#ffffff" },
      });
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = `trialtab-register-${slug}-qr.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch {
      setError("Could not generate QR PNG.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-4 border-t border-neutral-200 pt-4">
      <div className="shrink-0 rounded border border-neutral-300 bg-white p-1.5">
        <canvas
          ref={canvasRef}
          aria-label={`QR code for ${url}`}
          className="block h-[140px] w-[140px]"
        />
      </div>
      <div className="min-w-0 space-y-2">
        <p className="text-sm font-semibold text-black">
          Registration QR Code（公众号 / 海报用）
        </p>
        <p className="text-xs leading-5 text-neutral-600">
          1024×1024 高清纯黑白 PNG，带标准白边与高容错，适合直接插入微信公众号文章供微信长按识别。
        </p>
        {error ? (
          <p role="alert" className="text-xs font-medium text-red-800">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          disabled={downloading}
          onClick={() => void handleDownloadPng()}
          className="min-h-10 rounded-md border border-black bg-white px-3.5 py-2 text-xs font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {downloading ? "Generating PNG..." : "Download QR PNG (1024×1024)"}
        </button>
      </div>
    </div>
  );
}
