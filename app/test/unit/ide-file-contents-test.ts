import { describe, it } from 'node:test'
import assert from 'node:assert'
import { mkdir, readFile, unlink, writeFile } from 'fs/promises'
import * as path from 'path'
import { exec } from 'dugite'

import {
  decodeFileContents,
  isBinaryBuffer,
  isHighlightable,
  joinLines,
  MaxHighlightedFileLength,
  MaxViewableFileSize,
  readIdeFileContents,
  writeIdeFileLines,
  splitIntoLines,
} from '../../src/ui/changes/ide/ide-file-contents'
import { protectAssistedCommitResources } from '../../src/lib/git/repository-operation'
import { setupEmptyRepository } from '../helpers/repositories'

describe('ide-file-contents', () => {
  describe('splitIntoLines', () => {
    it('splits on LF, CRLF and CR', () => {
      assert.deepStrictEqual(splitIntoLines('a\nb\r\nc\rd'), [
        'a',
        'b',
        'c',
        'd',
      ])
    })

    it('does not add a line for a line ending at the end', () => {
      assert.deepStrictEqual(splitIntoLines('a\nb\n'), ['a', 'b'])
    })

    it('keeps blank lines, including the last one before the ending', () => {
      assert.deepStrictEqual(splitIntoLines('a\n\nb\n\n'), ['a', '', 'b', ''])
    })

    it('has no lines for empty text', () => {
      assert.deepStrictEqual(splitIntoLines(''), [])
    })
  })

  describe('isBinaryBuffer', () => {
    it('detects a NUL byte', () => {
      assert.strictEqual(isBinaryBuffer(Buffer.from([0x61, 0x00, 0x62])), true)
    })

    it('accepts text', () => {
      assert.strictEqual(isBinaryBuffer(Buffer.from('héllo\n')), false)
    })
  })

  describe('decodeFileContents', () => {
    it('decodes text and drops the byte order mark', () => {
      const result = decodeFileContents(Buffer.from('﻿a\nb\n'), false)

      assert.deepStrictEqual(result, {
        kind: 'text',
        lines: ['a', 'b'],
        format: {
          lineEnding: '\n',
          hasByteOrderMark: true,
          endsWithNewline: true,
        },
        isDeleted: false,
      })
    })

    it('remembers the line ending and a missing final newline', () => {
      const result = decodeFileContents(Buffer.from('a\r\nb'), false)

      assert.deepStrictEqual(result, {
        kind: 'text',
        lines: ['a', 'b'],
        format: {
          lineEnding: '\r\n',
          hasByteOrderMark: false,
          endsWithNewline: false,
        },
        isDeleted: false,
      })
    })

    it('writes back what was read for each format', () => {
      for (const text of ['a\nb\n', 'a\r\nb\r\n', 'a\nb', '﻿a\r\nb\r\n']) {
        const result = decodeFileContents(Buffer.from(text), false)

        assert.strictEqual(result.kind, 'text')

        if (result.kind === 'text') {
          assert.strictEqual(joinLines(result.lines, result.format), text)
        }
      }
    })

    it('reports binary files', () => {
      const result = decodeFileContents(Buffer.from([1, 0, 2]), false)

      assert.deepStrictEqual(result, { kind: 'binary' })
    })

    it('reports files that are too large', () => {
      const result = decodeFileContents(
        Buffer.alloc(MaxViewableFileSize + 1, 'a'),
        false
      )

      assert.deepStrictEqual(result, {
        kind: 'too-large',
        size: MaxViewableFileSize + 1,
      })
    })
  })

  it('protects files during assisted commits and allows saving again afterwards', async t => {
    const repo = await setupEmptyRepository(t)
    const file = path.join(repo.path, 'a.txt')
    await writeFile(file, 'original\n')
    const save = () =>
      writeIdeFileLines(repo, 'a.txt', ['edited'], {
        lineEnding: '\n',
        hasByteOrderMark: false,
        endsWithNewline: true,
      })
    const protection = protectAssistedCommitResources(repo.path)
    try {
      await assert.rejects(save, /assisted commit/i)
      assert.equal(await readFile(file, 'utf8'), 'original\n')
    } finally {
      protection.release()
    }
    await save()
    assert.equal(await readFile(file, 'utf8'), 'edited\n')
  })

  describe('readIdeFileContents', () => {
    it('reads a file from the working directory', async t => {
      const repo = await setupEmptyRepository(t)
      await writeFile(path.join(repo.path, 'a.txt'), 'one\ntwo\n')

      const result = await readIdeFileContents(repo, 'a.txt')

      assert.deepStrictEqual(result, {
        kind: 'text',
        lines: ['one', 'two'],
        format: {
          lineEnding: '\n',
          hasByteOrderMark: false,
          endsWithNewline: true,
        },
        isDeleted: false,
      })
    })

    it('shows the committed version of a deleted file', async t => {
      const repo = await setupEmptyRepository(t)
      await writeFile(path.join(repo.path, 'gone.txt'), 'old\n')
      await exec(['add', '.'], repo.path)
      await exec(['commit', '-m', 'add gone.txt'], repo.path)
      await unlink(path.join(repo.path, 'gone.txt'))

      const result = await readIdeFileContents(repo, 'gone.txt')

      assert.deepStrictEqual(result, {
        kind: 'text',
        lines: ['old'],
        format: {
          lineEnding: '\n',
          hasByteOrderMark: false,
          endsWithNewline: true,
        },
        isDeleted: true,
      })
    })

    it('reports a file that never existed as missing', async t => {
      const repo = await setupEmptyRepository(t)

      const result = await readIdeFileContents(repo, 'nope.txt')

      assert.deepStrictEqual(result, { kind: 'missing' })
    })

    it('reports a directory as not a file', async t => {
      const repo = await setupEmptyRepository(t)
      await mkdir(path.join(repo.path, 'dir'))

      const result = await readIdeFileContents(repo, 'dir')

      assert.deepStrictEqual(result, { kind: 'not-a-file' })
    })
  })

  describe('isHighlightable', () => {
    it('accepts ordinary files', () => {
      assert.strictEqual(isHighlightable(['const a = 1', 'a++']), true)
      assert.strictEqual(isHighlightable([]), true)
    })

    it('rejects files longer than the limit, counting line endings', () => {
      assert.strictEqual(
        isHighlightable(['a'.repeat(MaxHighlightedFileLength - 1)]),
        true
      )
      assert.strictEqual(
        isHighlightable(['a'.repeat(MaxHighlightedFileLength)]),
        false
      )
    })
  })
})
