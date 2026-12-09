import fs from "fs";
import NodeID3 from "node-id3";

export interface MetadataInput {
  title: string;
  speaker: string;
  series: string;
  date: string; // YYYY-MM-DD
  reference: string;
  summary?: string;
  imagePath?: string;
}

export function writeMetadata(
  audioPath: string,
  input: MetadataInput
): void {
  const year = input.date.slice(0, 4);

  const comment = [input.reference, input.summary]
    .filter(Boolean)
    .join(" — ");

  const tags: NodeID3.Tags = {
    title: input.title,
    artist: input.speaker,
    album: input.series,
    year,
    genre: "Religion & Spirituality",
    comment: { language: "eng", text: comment },
  };

  if (input.imagePath && fs.existsSync(input.imagePath)) {
    tags.image = input.imagePath;
  }

  const result = NodeID3.write(tags, audioPath);
  if (result !== true) {
    throw new Error("Failed to write ID3 tags to audio file");
  }
}
