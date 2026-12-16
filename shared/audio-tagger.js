(function (root) {
  "use strict";

  const CONTAINER_BOXES_WITH_FULLBOX_HEADER = new Set([
    "mvhd", "tkhd", "mdhd", "hdlr", "vmhd", "smhd",
    "dref", "stsd", "stts", "stsc", "stsz", "stco",
    "co64", "esds", "dfLa"
  ]);

  class FlacDemuxer {
    #readUint32BE(buf, offset) {
      return (buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3];
    }

    #readUint64BE(buf, offset) {
      const hi = BigInt(this.#readUint32BE(buf, offset) >>> 0);
      const lo = BigInt(this.#readUint32BE(buf, offset + 4) >>> 0);
      return (hi << 32n) | lo;
    }

    *#iterBoxes(buf, start, end) {
      let pos = start;
      while (pos + 8 <= end) {
        let size = this.#readUint32BE(buf, pos) >>> 0;
        const type = String.fromCharCode(...buf.slice(pos + 4, pos + 8));
        let dataStart = pos + 8;
        if (size === 1) {
          if (pos + 16 > end) break;
          size = Number(this.#readUint64BE(buf, pos + 8));
          dataStart = pos + 16;
        } else if (size === 0) {
          size = end - pos;
        }
        if (size < 8 || pos + size > end) break;
        yield { type, start: pos, size, dataStart };
        pos += size;
      }
    }

    #findBox(buf, start, end, targetType) {
      for (const box of this.#iterBoxes(buf, start, end)) {
        if (box.type === targetType) return box;
        const headerOffset = CONTAINER_BOXES_WITH_FULLBOX_HEADER.has(box.type) ? 4 : 0;
        const childStart = box.dataStart + headerOffset;
        if (childStart < box.start + box.size) {
          const found = this.#findBox(buf, childStart, box.start + box.size, targetType);
          if (found) return found;
        }
      }
      return null;
    }

    #findBoxes(buf, start, end, targetType) {
      const results = [];
      for (const box of this.#iterBoxes(buf, start, end)) {
        if (box.type === targetType) results.push(box);
        const headerOffset = CONTAINER_BOXES_WITH_FULLBOX_HEADER.has(box.type) ? 4 : 0;
        const childStart = box.dataStart + headerOffset;
        if (childStart < box.start + box.size) {
          results.push(...this.#findBoxes(buf, childStart, box.start + box.size, targetType));
        }
      }
      return results;
    }

    #findDfLa(buf, flacEntry) {
      const start = flacEntry.dataStart;
      const end = flacEntry.start + flacEntry.size;
      for (let i = start; i <= end - 8; i++) {
        if (buf[i + 4] === 100 && buf[i + 5] === 102 && buf[i + 6] === 76 && buf[i + 7] === 97) {
          const size = this.#readUint32BE(buf, i) >>> 0;
          if (size >= 8 && i + size <= end) {
            return { type: "dfLa", start: i, size, dataStart: i + 8 };
          }
        }
      }
      return null;
    }

    #parseStsz(box, buf) {
      const data = buf.slice(box.dataStart + 4, box.start + box.size);
      if (data.length < 8) return null;
      const sampleSize = this.#readUint32BE(data, 0) >>> 0;
      const sampleCount = this.#readUint32BE(data, 4) >>> 0;
      if (sampleCount === 0) return [];
      if (sampleSize !== 0) return Array.from({ length: sampleCount }, () => sampleSize);
      const sizes = [];
      for (let i = 0, offset = 8; i < sampleCount && offset + 4 <= data.length; i++, offset += 4) {
        sizes.push(this.#readUint32BE(data, offset) >>> 0);
      }
      return sizes;
    }

    #parseStsc(box, buf) {
      const data = buf.slice(box.dataStart + 4, box.start + box.size);
      if (data.length < 4) return [];
      const count = this.#readUint32BE(data, 0) >>> 0;
      const entries = [];
      for (let i = 0, offset = 4; i < count && offset + 12 <= data.length; i++, offset += 12) {
        entries.push({
          firstChunk: this.#readUint32BE(data, offset) >>> 0,
          samplesPerChunk: this.#readUint32BE(data, offset + 4) >>> 0
        });
      }
      return entries;
    }

    #parseCo64(box, buf) {
      const data = buf.slice(box.dataStart + 4, box.start + box.size);
      if (data.length < 4) return [];
      const count = this.#readUint32BE(data, 0) >>> 0;
      const offsets = [];
      for (let i = 0, offset = 4; i < count && offset + 8 <= data.length; i++, offset += 8) {
        offsets.push(Number(this.#readUint64BE(data, offset)));
      }
      return offsets;
    }

    #parseStco(box, buf) {
      const data = buf.slice(box.dataStart + 4, box.start + box.size);
      if (data.length < 4) return [];
      const count = this.#readUint32BE(data, 0) >>> 0;
      const offsets = [];
      for (let i = 0, offset = 4; i < count && offset + 4 <= data.length; i++, offset += 4) {
        offsets.push(this.#readUint32BE(data, offset) >>> 0);
      }
      return offsets;
    }

    #samplesForChunk(chunkIndex, stscEntries) {
      for (let i = stscEntries.length - 1; i >= 0; i--) {
        if (chunkIndex >= stscEntries[i].firstChunk) {
          return stscEntries[i].samplesPerChunk;
        }
      }
      return stscEntries[0]?.samplesPerChunk ?? 0;
    }

    #extractSamples(buf, mdatBox) {
      const stszBox = this.#findBox(buf, 0, buf.length, "stsz");
      const stscBox = this.#findBox(buf, 0, buf.length, "stsc");
      const co64Box = this.#findBox(buf, 0, buf.length, "co64");
      const stcoBox = this.#findBox(buf, 0, buf.length, "stco");
      if (!stszBox || !stscBox || (!co64Box && !stcoBox)) {
        return buf.slice(mdatBox.dataStart, mdatBox.start + mdatBox.size);
      }

      const sizes = this.#parseStsz(stszBox, buf);
      const stsc = this.#parseStsc(stscBox, buf);
      const offsets = co64Box ? this.#parseCo64(co64Box, buf) : this.#parseStco(stcoBox, buf);
      if (!sizes?.length || !offsets.length || !stsc.length) {
        return buf.slice(mdatBox.dataStart, mdatBox.start + mdatBox.size);
      }

      const totalSize = sizes.reduce((sum, n) => sum + n, 0);
      if (totalSize === 0) return buf.slice(mdatBox.dataStart, mdatBox.start + mdatBox.size);

      const out = new Uint8Array(totalSize);
      let writePos = 0;
      let sampleIdx = 0;

      for (let chunkIdx = 0; chunkIdx < offsets.length && sampleIdx < sizes.length; chunkIdx++) {
        const chunkOffset = offsets[chunkIdx];
        const count = this.#samplesForChunk(chunkIdx + 1, stsc);
        if (chunkOffset + (count > 0 ? sizes[sampleIdx] : 0) > buf.length) break;
        let readPos = chunkOffset;
        for (let s = 0; s < count && sampleIdx < sizes.length; s++, sampleIdx++) {
          const len = sizes[sampleIdx];
          if (readPos + len > buf.length) break;
          out.set(buf.slice(readPos, readPos + len), writePos);
          readPos += len;
          writePos += len;
        }
      }
      return writePos !== totalSize ? out.slice(0, writePos) : out;
    }

    #parseStreamInfo(streamInfo) {
      const view = new DataView(streamInfo.buffer, streamInfo.byteOffset, streamInfo.byteLength);
      const packed = this.#readUint64BE(streamInfo, 10);
      return {
        minBlockSize: view.getUint16(0, false),
        sampleRate: Number((packed >> 44n) & 0xFFFFFn),
        totalSamples: Number(packed & 0xFFFFFFFFFn)
      };
    }

    #makeBlockHeader(type, size, isLast = false) {
      const header = new Uint8Array(4);
      header[0] = (isLast ? 0x80 : 0) | (type & 0x7F);
      header[1] = (size >> 16) & 0xFF;
      header[2] = (size >> 8) & 0xFF;
      header[3] = size & 0xFF;
      return header;
    }

    #buildSeekTable(framesBuf, sampleRate, minBlockSize, totalSamples) {
      const entries = [{ sampleNumber: 0, offset: 0, samplesInFrame: minBlockSize }];
      const targetPoints = Math.max(2, Math.floor(totalSamples / (10 * sampleRate || 1)));
      const interval = Math.max(1, Math.floor(totalSamples / targetPoints));
      let pos = 0;
      let sampleSum = 0;

      while (pos + 2 < framesBuf.length) {
        const frameStart = pos;
        if (((framesBuf[pos] << 6) | (framesBuf[pos + 1] >> 2)) !== 0x3FFE) break;
        const blockCode = (framesBuf[pos + 2] >> 4) & 0x0F;
        let samples = 0;
        if (blockCode === 1) samples = 192;
        else if (blockCode >= 2 && blockCode <= 5) samples = 576 * (2 ** (blockCode - 2));
        else if (blockCode === 6) samples = framesBuf[pos + 5] + 1;
        else if (blockCode === 7) samples = (framesBuf[pos + 5] << 8) + framesBuf[pos + 6] + 1;
        else break;

        let nextPos = frameStart + (blockCode === 6 ? 6 : blockCode === 7 ? 7 : 5) + samples + 2;
        while (nextPos + 2 <= framesBuf.length && ((framesBuf[nextPos] << 6) | (framesBuf[nextPos + 1] >> 2)) !== 0x3FFE) {
          nextPos++;
        }
        if (nextPos > framesBuf.length) nextPos = framesBuf.length;

        if (sampleSum > 0 && (sampleSum % interval) < samples && entries.length < targetPoints) {
          entries.push({ sampleNumber: sampleSum, offset: frameStart, samplesInFrame: samples });
        }
        pos = nextPos;
        sampleSum += samples;
        if (sampleSum >= totalSamples) break;
      }

      entries.push({ sampleNumber: 0xFFFFFFFFFFFFFFFFn, offset: 0, samplesInFrame: 0 });
      const body = new Uint8Array(18 * entries.length);
      const view = new DataView(body.buffer);
      entries.forEach((entry, idx) => {
        view.setBigUint64(18 * idx, BigInt(entry.sampleNumber), false);
        view.setBigUint64(18 * idx + 8, BigInt(entry.offset), false);
        view.setUint16(18 * idx + 16, entry.samplesInFrame, false);
      });

      const header = this.#makeBlockHeader(3, body.length, false);
      const block = new Uint8Array(header.length + body.length);
      block.set(header, 0);
      block.set(body, header.length);
      return block;
    }

    demux(mp4ArrayBuffer) {
      const buf = new Uint8Array(mp4ArrayBuffer);
      const mdats = this.#findBoxes(buf, 0, buf.length, "mdat");
      if (!mdats.length) throw new Error("MP4 demux: mdat box not found");

      const stsd = this.#findBox(buf, 0, buf.length, "stsd");
      if (!stsd) throw new Error("MP4 demux: stsd box not found");

      const entryCountOffset = stsd.dataStart + 4;
      if ((this.#readUint32BE(buf, entryCountOffset) >>> 0) === 0) {
        throw new Error("MP4 demux: no sample entries");
      }

      let flacEntry = null;
      for (const box of this.#iterBoxes(buf, entryCountOffset + 4, stsd.start + stsd.size)) {
        if (box.type === "fLaC") {
          flacEntry = box;
          break;
        }
      }
      if (!flacEntry) throw new Error("MP4 demux: fLaC sample entry not found");

      const dfLa = this.#findDfLa(buf, flacEntry);
      if (!dfLa) throw new Error("MP4 demux: dfLa box not found");

      const metaBytes = buf.slice(dfLa.dataStart + 4, dfLa.start + dfLa.size);
      const blocks = [];
      for (let offset = 0; offset + 4 <= metaBytes.length;) {
        const isLast = !!(metaBytes[offset] & 0x80);
        const len = (metaBytes[offset + 1] << 16) | (metaBytes[offset + 2] << 8) | metaBytes[offset + 3];
        if (offset + 4 + len > metaBytes.length) break;
        blocks.push(metaBytes.slice(offset, offset + 4 + len));
        offset += 4 + len;
        if (isLast) break;
      }
      if (!blocks.length) throw new Error("MP4 demux: no FLAC metadata blocks");

      const streamInfoBlock = new Uint8Array(blocks[0]);
      streamInfoBlock[0] &= 0x7F;
      const streamInfo = this.#parseStreamInfo(streamInfoBlock.slice(4));
      const frames = this.#extractSamples(buf, mdats[0]);
      const seekTable = new Uint8Array(
        this.#buildSeekTable(frames, streamInfo.sampleRate, streamInfo.minBlockSize, streamInfo.totalSamples)
      );
      seekTable[0] |= 0x80;

      const parts = [new TextEncoder().encode("fLaC"), streamInfoBlock, seekTable, frames];
      const total = parts.reduce((sum, p) => sum + p.length, 0);
      const out = new Uint8Array(total);
      let cursor = 0;
      for (const part of parts) {
        out.set(part, cursor);
        cursor += part.length;
      }
      return out.buffer;
    }

    #buildPictureBlock(mimeType, imageBuffer) {
      const encoder = new TextEncoder();
      const mimeBytes = encoder.encode(mimeType);
      const imgBytes = new Uint8Array(imageBuffer);
      const body = new Uint8Array(32 + mimeBytes.length + imgBytes.length);
      const view = new DataView(body.buffer);
      let offset = 0;
      view.setUint32(offset, 3, false); offset += 4;
      view.setUint32(offset, mimeBytes.length, false); offset += 4;
      body.set(mimeBytes, offset); offset += mimeBytes.length;
      view.setUint32(offset, 0, false); offset += 4;
      view.setUint32(offset, 0, false); offset += 4;
      view.setUint32(offset, 0, false); offset += 4;
      view.setUint32(offset, 0, false); offset += 4;
      view.setUint32(offset, 0, false); offset += 4;
      view.setUint32(offset, imgBytes.length, false); offset += 4;
      body.set(imgBytes, offset);

      const header = this.#makeBlockHeader(6, body.length, false);
      const block = new Uint8Array(header.length + body.length);
      block.set(header, 0);
      block.set(body, header.length);
      return block;
    }

    #buildVorbisCommentBlock(fields) {
      const encoder = new TextEncoder();
      const vendor = encoder.encode("YandexMusic.pro");
      const entries = Object.entries(fields)
        .filter(([, val]) => Boolean(val))
        .map(([k, v]) => encoder.encode(`${k}=${v}`));

      const payloadLen = 4 + vendor.length + 4 + entries.reduce((sum, e) => sum + 4 + e.length, 0);
      const body = new Uint8Array(payloadLen);
      const view = new DataView(body.buffer);
      let offset = 0;
      view.setUint32(offset, vendor.length, true); offset += 4;
      body.set(vendor, offset); offset += vendor.length;
      view.setUint32(offset, entries.length, true); offset += 4;
      for (const entry of entries) {
        view.setUint32(offset, entry.length, true); offset += 4;
        body.set(entry, offset); offset += entry.length;
      }

      const header = this.#makeBlockHeader(4, body.length, false);
      const block = new Uint8Array(header.length + body.length);
      block.set(header, 0);
      block.set(body, header.length);
      return block;
    }

    injectMetadata(flacBuffer, fields, coverBuffer) {
      const buf = new Uint8Array(flacBuffer);
      const existingBlocks = [];
      let audioOffset = 4;

      for (let offset = 4; offset + 4 <= buf.length;) {
        const isLast = !!(buf[offset] & 0x80);
        const len = (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3];
        if (offset + 4 + len > buf.length) break;
        const block = buf.slice(offset, offset + 4 + len);
        block[0] &= 0x7F;
        existingBlocks.push(block);
        offset += 4 + len;
        if (isLast) {
          audioOffset = offset;
          break;
        }
      }

      const vorbisBlock = this.#buildVorbisCommentBlock(fields);
      let pictureBlock = null;
      if (coverBuffer) {
        const mime = detectImageMime(coverBuffer);
        pictureBlock = this.#buildPictureBlock(mime, coverBuffer);
      }

      const audioFrames = buf.slice(audioOffset);
      const parts = [buf.slice(0, 4), ...existingBlocks, vorbisBlock];
      if (pictureBlock) parts.push(pictureBlock);
      const lastMetaBlock = parts[parts.length - 1];
      lastMetaBlock[0] |= 0x80;
      parts.push(audioFrames);

      const total = parts.reduce((sum, p) => sum + p.length, 0);
      const out = new Uint8Array(total);
      let cursor = 0;
      for (const part of parts) {
        out.set(part, cursor);
        cursor += part.length;
      }
      return out.buffer;
    }
  }

  function detectImageMime(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 255 && bytes[1] === 216) return "image/jpeg";
    if (bytes[0] === 137 && bytes[1] === 80) return "image/png";
    if (bytes[0] === 71 && bytes[1] === 73) return "image/gif";
    return "image/jpeg";
  }

  function applyId3Tags(arrayBuffer, meta = {}, coverBuffer = null) {
    if (typeof root.browserId3Writer !== "function") return arrayBuffer;
    try {
      const writer = new root.browserId3Writer(arrayBuffer);
      if (meta.title) writer.setFrame("TIT2", String(meta.title));
      if (meta.artist) {
        writer.setFrame("TPE1", [String(meta.artist)]).setFrame("TPE2", String(meta.artist));
      }
      if (meta.album) writer.setFrame("TALB", String(meta.album));
      const yearNum = parseInt(String(meta.year || ""), 10);
      if (Number.isFinite(yearNum) && yearNum > 0) writer.setFrame("TYER", yearNum);
      if (meta.label) writer.setFrame("TPUB", String(meta.label));
      const trackNum = parseInt(String(meta.position || ""), 10);
      if (Number.isFinite(trackNum) && trackNum > 0) writer.setFrame("TRCK", String(trackNum));

      if (coverBuffer && coverBuffer.byteLength > 0) {
        try {
          writer.setFrame("APIC", { type: 3, data: coverBuffer, description: "" });
        } catch {
          // Ignore unsupported/corrupt cover images without failing track tagging.
        }
      }
      writer.addTag();
      return writer.arrayBuffer;
    } catch {
      return arrayBuffer;
    }
  }

  const demuxer = new FlacDemuxer();

  function packageAudioBuffer({ audioBuffer, coverBuffer = null, format = "mp3", meta = {}, applyTags = true }) {
    if (format === "flac") {
      try {
        let flacBuf = demuxer.demux(audioBuffer);
        if (applyTags) {
          const trackNum = parseInt(String(meta.position || ""), 10);
          flacBuf = demuxer.injectMetadata(
            flacBuf,
            {
              TITLE: meta.title || "",
              ARTIST: meta.artist || "",
              ALBUM: meta.album || "",
              DATE: meta.year || "",
              TRACKNUMBER: Number.isFinite(trackNum) && trackNum > 0 ? String(trackNum) : "",
              ORGANIZATION: meta.label || ""
            },
            coverBuffer
          );
        }
        return { buffer: flacBuf, mimeType: "audio/flac", ext: "flac" };
      } catch {
        // Yandex occasionally serves MP3 fallback even when lossless is requested.
      }
    }

    const finalBuffer = applyTags ? applyId3Tags(audioBuffer, meta, coverBuffer) : audioBuffer;
    return { buffer: finalBuffer, mimeType: "audio/mpeg", ext: "mp3" };
  }

  const api = {
    FlacDemuxer,
    applyId3Tags,
    packageAudioBuffer
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.YaMusicTagger = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
