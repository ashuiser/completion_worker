// Starts on trigger from SQS_5
// Object key is in the format albumId/fileId/requestedHeight.mp4 or in case of image albumId/fileId/jpg.jpg
// Get file entry from files table using fileId
// If contentType is image then check if imgJpegKey, imgJpegSize, imgWebpKey, imgWebpSize are set
// If contentType is video then check what resolution is expected by rawFileHeight and check if all segments are processed for that resolution (Like if rawFileHeight is 1080 then check if all segments are processed for 720p, 480p i.e. all value in totalXpSegmentsProcessed array is true)
// If yes: Update the file entry in the files table to processed
// Return to delete the message in both case

import type { SQSEvent, S3Event } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
  type GetCommandOutput,
} from "@aws-sdk/lib-dynamodb";

const DB_FILES_TABLE_NAME = process.env.DB_FILES_TABLE_NAME;

const dynamoDBClient = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(dynamoDBClient);

// 1 - message_generated
// 2 - completely_processed
interface IFileTableItemCommon {
  fileId: string;
  fileName: string;
  albumId: string;
  contentType: string;
  thumbnailKey?: string;
  ownerUserId: string;
  ownerUserName?: string;
  rawFileKey: string;
  rawFileSize: number;
  rawFileHeight: number;
  rawFileWidth: number;
  processingStatus: 1 | 2;
}

// 0 - initialized
// 1 - message_generated
// 2 - ffmpeg_processed
// 3 - __

interface IFileTableItemVideo extends IFileTableItemCommon {
  segmentDuration: number;
  totalSegments: number;
  totalResolutions: number;
  vid1080pKey?: string;
  vid1080pSize?: number;
  total1080pSegmentsStatus?: (0 | 1 | 2)[];
  vid720pKey?: string;
  vid720pSize?: number;
  total720pSegmentsStatus?: (0 | 1 | 2)[];
  vid480pKey?: string;
  vid480pSize?: number;
  total480pSegmentsStatus?: (0 | 1 | 2)[];
}

interface IFileTableItemImage extends IFileTableItemCommon {
  imgJpegKey?: string;
  imgJpegSize?: number;
  imgWebpKey?: string;
  imgWebpSize?: number;
}

export const main = async (event: SQSEvent): Promise<void> => {
  try {
    console.log("Processing SQS_5 event:", event);
    const record = event.Records[0];

    if (!record) {
      throw new Error(
        JSON.stringify({ message: "No records found in event", event }),
      );
    }

    const parsedBody = JSON.parse(record.body);
    console.log("Parsed body:", parsedBody);

    if (parsedBody?.Event === "s3:TestEvent") {
      console.log("S3 TestEvent received. Skipping processing.");
      return;
    }

    if (
      !parsedBody?.Records ||
      !Array.isArray(parsedBody.Records) ||
      parsedBody.Records.length === 0
    ) {
      console.warn("Unknown or malformed SQS message, skipping:", parsedBody);
      return;
    }

    const s3Records = (parsedBody as S3Event).Records[0];

    if (!parsedBody || !s3Records) {
      throw new Error(
        JSON.stringify({
          message: "No S3 records found in SQS message",
          event,
        }),
      );
    }

    const allowedEvents = new Set([
      "ObjectCreated:Put",
      "ObjectCreated:Post",
      "ObjectCreated:CompleteMultipartUpload",
    ]);

    if (!allowedEvents.has(s3Records.eventName)) {
      console.log(`Ignoring event: ${s3Records.eventName}`);
      return; //delete the message from the queue by returning without processing
    }

    const objectKey = s3Records.s3.object.key;
    const parts = objectKey.split("/").filter(Boolean);
    const albumId = parts[0];
    const fileId = parts[1];
    const fileName = parts[2];

    if (
      !objectKey ||
      !parts ||
      parts.length < 3 ||
      !albumId ||
      !fileId ||
      !fileName
    ) {
      throw new Error("Invalid S3 object key format.");
    }

    const FileResponse: GetCommandOutput = await docClient.send(
      new GetCommand({
        TableName: DB_FILES_TABLE_NAME,
        Key: {
          fileId: fileId,
        },
      }),
    );

    const fileItem = FileResponse.Item as IFileTableItemCommon;

    if (!fileItem) {
      console.log("File item not found in the database.");
      return;
    }

    const contentType = fileItem.contentType;

    let fileProcessed = false;

    if (contentType.startsWith("image")) {
      console.log("Received image file, skipping processing.");
      // console.log(
      //   "Received image file, checking if all variants are processed.",
      // );
      // const fileItemImage = fileItem as IFileTableItemImage;

      // const { imgJpegKey, imgJpegSize, imgWebpKey, imgWebpSize } =
      //   fileItemImage;

      // if (
      //   imgJpegKey &&
      //   imgJpegSize !== undefined &&
      //   imgWebpKey &&
      //   imgWebpSize !== undefined
      // ) {
      //   fileProcessed = true;
      //   console.log("All variants of image file are processed.");
      // } else {
      //   console.log("Not all variants of image file are processed.");
      // }
    } else if (contentType.startsWith("video")) {
      console.log(
        "Video file received, checking if all requested heights are processed.",
      );
      const fileItemVideo = fileItem as IFileTableItemVideo;

      const {
        rawFileHeight,
        total1080pSegmentsStatus,
        total720pSegmentsStatus,
        total480pSegmentsStatus,
      } = fileItemVideo;

      if (rawFileHeight >= 2160) {
        if (
          !total1080pSegmentsStatus ||
          !total720pSegmentsStatus ||
          !total480pSegmentsStatus
        ) {
          throw new Error("Invalid segments status.");
        }
        if (
          checkIfAllProcessed(total1080pSegmentsStatus) ||
          checkIfAllProcessed(total720pSegmentsStatus) ||
          checkIfAllProcessed(total480pSegmentsStatus)
        ) {
          fileProcessed = true;
        }
      } else if (rawFileHeight >= 1080) {
        if (!total720pSegmentsStatus || !total480pSegmentsStatus) {
          throw new Error("Invalid segments status.");
        }
        if (
          checkIfAllProcessed(total720pSegmentsStatus) ||
          checkIfAllProcessed(total480pSegmentsStatus)
        ) {
          fileProcessed = true;
        }
      } else if (rawFileHeight >= 720) {
        if (!total480pSegmentsStatus) {
          throw new Error("Invalid segments status.");
        }
        if (checkIfAllProcessed(total480pSegmentsStatus)) {
          fileProcessed = true;
        }
      } else {
        fileProcessed = true;
      }

      if (fileProcessed) {
        console.log("All variants of video file are processed.");
      } else {
        console.log("Not all variants of video file are processed.");
      }
    } else {
      throw new Error("Invalid content type.");
    }

    if (fileProcessed) {
      console.log("Updating file status to processed.");
      await docClient.send(
        new UpdateCommand({
          TableName: DB_FILES_TABLE_NAME,
          Key: {
            fileId: fileId,
          },
          UpdateExpression: "SET processingStatus = :processingStatus",
          ExpressionAttributeValues: {
            ":processingStatus": 2,
          },
        }),
      );
      console.log("File status updated to processed.");
    }
    console.log(
      "Processing completed, returning to delete message from queue.",
    );
    return;
  } catch (error) {
    console.error(error);
    throw error;
  }
};

const checkIfAllProcessed = (array: (0 | 1 | 2)[]): boolean => {
  return array.every((item) => item === 2);
};
