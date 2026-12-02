import { S3Client, PutObjectCommand, GetObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { config } from './config.js';

// Credentials come from the Fargate task role (LabRole in Learner Lab).
const s3 = new S3Client({ region: config.region });

export async function putReport(key, pdf) {
  await s3.send(new PutObjectCommand({
    Bucket: config.bucket,
    Key: key,
    Body: pdf,
    ContentType: 'application/pdf',
    ServerSideEncryption: 'AES256'
  }));
}

// Returns { body (readable stream), contentLength }. Throws an error named NoSuchKey when the object is gone.
export async function getReport(key) {
  const out = await s3.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
  return { body: out.Body, contentLength: out.ContentLength };
}

export async function checkBucket(timeoutMs = 3000) {
  await s3.send(new HeadBucketCommand({ Bucket: config.bucket }), { abortSignal: AbortSignal.timeout(timeoutMs) });
}
