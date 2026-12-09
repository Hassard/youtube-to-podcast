-- AlterTable
ALTER TABLE "sermons" ADD COLUMN "audio_url" TEXT,
ADD COLUMN "audio_file_size" INTEGER,
ADD COLUMN "duration" INTEGER,
ADD COLUMN "image_url" TEXT,
ADD COLUMN "youtube_url" TEXT,
ADD COLUMN "published_at" TIMESTAMP(3),
ADD COLUMN "segments" JSONB;

-- CreateTable
CREATE TABLE "podcast_feeds" (
    "id" SERIAL NOT NULL,
    "church_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "category" TEXT NOT NULL,
    "subcategory" TEXT,
    "image_url" TEXT NOT NULL,
    "feed_url" TEXT,
    "website_url" TEXT,
    "explicit" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "podcast_feeds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "podcast_feeds_church_id_key" ON "podcast_feeds"("church_id");

-- AddForeignKey
ALTER TABLE "podcast_feeds" ADD CONSTRAINT "podcast_feeds_church_id_fkey" FOREIGN KEY ("church_id") REFERENCES "churches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
