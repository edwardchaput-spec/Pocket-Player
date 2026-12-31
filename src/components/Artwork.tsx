import { useEffect, useState } from 'react';

import fallbackArtwork from '../assets/fallback-artwork.svg';

interface ArtworkProps {
  proxyBaseUrl: string;
  coverId?: string | null | undefined;
  size?: number;
  alt: string;
  className?: string;
}

/** A cover can fail while the connection is still coming up, so try again. */
const RETRY_DELAYS_MS = [2_000, 8_000];

export function Artwork({ proxyBaseUrl, coverId, size = 360, alt, className }: ArtworkProps) {
  const source = coverId
    ? `${proxyBaseUrl}/cover/${encodeURIComponent(coverId)}?size=${size}`
    : fallbackArtwork;
  return <ArtworkImage key={source} source={source} alt={alt} className={className} />;
}

function ArtworkImage({
  source,
  alt,
  className,
}: {
  source: string;
  alt: string;
  className: string | undefined;
}) {
  const [failures, setFailures] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!failed) return;
    const delay = RETRY_DELAYS_MS[failures - 1];
    if (delay === undefined) return;
    const timer = window.setTimeout(() => setFailed(false), delay);
    return () => window.clearTimeout(timer);
  }, [failed, failures]);

  return (
    <img
      className={className}
      src={failed ? fallbackArtwork : source}
      alt={alt}
      loading="lazy"
      onError={() => {
        if (failed || source === fallbackArtwork) return;
        setFailures((count) => count + 1);
        setFailed(true);
      }}
    />
  );
}
