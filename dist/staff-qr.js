(() => {
  let loading;
  const loadJsQR = () => {
    loading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'vendor/jsQR.js';
      script.onload = () => resolve(window.jsQR);
      script.onerror = () => { script.remove(); reject(new Error('jsQR')); };
      document.head.append(script);
    }).catch((error) => { loading = undefined; throw error; });
    return loading;
  };

  const aristocutCode = (value) => /^aristocut:[a-z0-9]{6}$/i.test(value);

  async function chooseDecoder(NativeDetector, load = loadJsQR) {
    if (NativeDetector) {
      try {
        const detector = new NativeDetector({ formats: ['qr_code'] });
        return {
          kind: 'native',
          read: async (video) => (await detector.detect(video)).find((code) => aristocutCode(code.rawValue))?.rawValue
        };
      } catch { /* QR format unavailable */ }
    }
    try {
      const jsQR = await load();
      if (typeof jsQR !== 'function') return { kind: 'typed' };
      return { kind: 'jsqr', read: readCanvas(jsQR) };
    } catch {
      return { kind: 'typed' };
    }
  }

  function readCanvas(jsQR) {
    let canvas;
    return (video) => {
      if (!video.videoWidth || !video.videoHeight) return;
      canvas ||= document.createElement('canvas');
      const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'attemptBoth' });
      if (result && aristocutCode(result.data)) return result.data;
    };
  }

  window.StaffQR = { chooseDecoder };
})();
