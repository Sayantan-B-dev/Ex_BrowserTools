/*
 * Tiny dependency-free ZIP writer (store method, UTF-8 names).
 * Bundles fetched assets plus generated text files without any library.
 */
(function () {
  const TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) crc = TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  const encoder = new TextEncoder();

  function dosTime(date) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, day };
  }

  function createZip(files) {
    const now = new Date();
    const stamp = dosTime(now);
    const chunks = [];
    const central = [];
    let offset = 0;

    const utf8Flag = 0x0800;

    for (const file of files) {
      const nameBytes = encoder.encode(file.name);
      const data = file.data instanceof Uint8Array ? file.data : encoder.encode(String(file.data));
      const crc = crc32(data);
      const local = new Uint8Array(30 + nameBytes.length);
      const view = new DataView(local.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, utf8Flag, true);
      view.setUint16(8, 0, true);
      view.setUint16(10, stamp.time, true);
      view.setUint16(12, stamp.day, true);
      view.setUint32(14, crc, true);
      view.setUint32(18, data.length, true);
      view.setUint32(22, data.length, true);
      view.setUint16(26, nameBytes.length, true);
      view.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      chunks.push(local, data);

      const directory = new Uint8Array(46 + nameBytes.length);
      const dirView = new DataView(directory.buffer);
      dirView.setUint32(0, 0x02014b50, true);
      dirView.setUint16(4, 20, true);
      dirView.setUint16(6, 20, true);
      dirView.setUint16(8, utf8Flag, true);
      dirView.setUint16(10, 0, true);
      dirView.setUint16(12, stamp.time, true);
      dirView.setUint16(14, stamp.day, true);
      dirView.setUint32(16, crc, true);
      dirView.setUint32(20, data.length, true);
      dirView.setUint32(24, data.length, true);
      dirView.setUint16(28, nameBytes.length, true);
      dirView.setUint16(30, 0, true);
      dirView.setUint16(32, 0, true);
      dirView.setUint16(34, 0, true);
      dirView.setUint16(36, 0, true);
      dirView.setUint32(38, 0, true);
      dirView.setUint32(42, offset, true);
      directory.set(nameBytes, 46);
      central.push(directory);

      offset += local.length + data.length;
    }

    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(4, 0, true);
    endView.setUint16(6, 0, true);
    endView.setUint16(8, files.length, true);
    endView.setUint16(10, files.length, true);
    endView.setUint32(12, centralSize, true);
    endView.setUint32(16, offset, true);
    endView.setUint16(20, 0, true);

    return new Blob([...chunks, ...central, end], { type: "application/zip" });
  }

  window.CollectItZip = { createZip, crc32 };
})();
