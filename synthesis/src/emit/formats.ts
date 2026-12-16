/**
 * The output folder's format, version 1: what `manifest.json`, `questions.json`
 * and `certificate.json` hold, frozen so a reader written today (an auditor's
 * script, a project's test, another tool) keeps reading folders written later.
 * Each schema lives in `schema/` and is published at its `$id`.
 *
 * manifest.json and certificate.json name their schema in `$schema`.
 * questions.json stays a bare array, as every version wrote it (the fixture
 * tests domain-build-fixtures generates read it so); the manifest's `$schema`
 * versions the folder, questions.json included.
 */
import { sha256 } from './sha256.js';

export const OUTPUT_FORMAT_MAJOR = 1;
export const MANIFEST_SCHEMA_ID = 'https://specy.ai/schemas/synthy-manifest/1.json';
export const QUESTIONS_SCHEMA_ID = 'https://specy.ai/schemas/synthy-questions/1.json';
export const CERTIFICATE_SCHEMA_ID = 'https://specy.ai/schemas/synthy-certificate/1.json';

/** A file synthy read to make the data: its path as the scenario names it, and the SHA-256 of its bytes. */
export interface InputFile {
    role: 'domain' | 'scenario' | 'given' | 'pack' | 'words' | 'grammar' | 'inferences';
    file: string;
    sha256: string;
    /** given: the entity; words, grammar: the field. */
    of?: string;
}

/** SHA-256 of each file's bytes, by path: what a certificate's answers hold for. */
export type FileDigests = Record<string, string>;

export type Hasher = (text: string) => string;

/** The digests of the files that carry the data and its questions: every table file and questions.json. */
export function dataDigests(files: { path: string; text: string }[], tables: string[], hash: Hasher = sha256): FileDigests {
    const wanted = new Set([...tables, 'questions.json']);
    const out: FileDigests = {};
    for (const f of files) if (wanted.has(f.path)) out[f.path] = hash(f.text);
    return out;
}
