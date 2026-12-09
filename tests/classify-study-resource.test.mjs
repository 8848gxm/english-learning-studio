import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyStudyResource } from '../src/lib/classify-study-resource.mjs';

test('classifies supported study media by MIME type or extension', () => {
  const cases = [
    [{ name: 'lesson.pdf', type: 'application/octet-stream' }, 'pdf'],
    [{ name: 'lesson', type: 'application/pdf' }, 'pdf'],
    [{ name: 'listening.m4a', type: '' }, 'audio'],
    [{ name: 'lesson', type: 'audio/mpeg' }, 'audio'],
    [{ name: 'class.mp4', type: '' }, 'video'],
    [{ name: 'class', type: 'video/quicktime' }, 'video'],
    [{ name: 'notes.png', type: '' }, 'image'],
    [{ name: 'photo', type: 'image/jpeg' }, 'image'],
  ];
  for (const [file, expected] of cases) assert.equal(classifyStudyResource(file), expected, file.name);
});

test('does not misclassify unsupported files as images', () => {
  for (const file of [
    { name: 'answers.csv', type: 'text/csv' },
    { name: 'archive.zip', type: 'application/zip' },
    { name: 'unknown', type: 'application/octet-stream' },
  ]) assert.equal(classifyStudyResource(file), null, file.name);
});
