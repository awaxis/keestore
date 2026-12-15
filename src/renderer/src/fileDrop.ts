/**
 * Files dropped from the Finder or the Explorer onto an entry (CR-051). Read in the window: their content
 * only goes into the database.
 */
import { useRef, useState, type DragEvent } from 'react'
import type { FileData } from './kdbx/database'

/** Above this in total, dropping asks first: attachments are meant for small files (keys, certificates). */
export const DROP_ASK_ABOVE = 1024 * 1024

/** Files from outside the window, not an entry or a group dragged inside it. */
export const carriesFiles = (e: DragEvent): boolean => e.dataTransfer.types.includes('Files')

/** The dropped files, read; folders are counted, not read. */
export async function readDropped(dt: DataTransfer): Promise<{ files: FileData[]; folders: number }> {
  const items = [...dt.items].filter((i) => i.kind === 'file')
  const folders = items.filter((i) => i.webkitGetAsEntry()?.isDirectory).length
  const plain = items.filter((i) => !i.webkitGetAsEntry()?.isDirectory).map((i) => i.getAsFile()).filter((f): f is File => !!f)
  const files = await Promise.all(plain.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })))
  return { files, folders }
}

/**
 * Dropped .passkey files (CR-067): their paths, when every file dropped is one; else null, and they are attached.
 * The main process reads them, so their keys never come to the window.
 */
export function droppedPasskeys(dt: DataTransfer): string[] | null {
  const files = [...dt.files]
  if (!files.length || !files.every((f) => /\.passkey$/i.test(f.name))) return null
  const paths = window.keestore.pathsOfFiles(files)
  return paths.length === files.length ? paths : null
}

/**
 * Handlers making an element a drop target for files, and whether files are over it (to frame it).
 * Enter and leave also fire for the element's children: a counter tells when the pointer really left.
 */
export function useFileDrop(onDrop: (dt: DataTransfer) => void): {
  over: boolean
  handlers: { onDragEnter: (e: DragEvent) => void; onDragOver: (e: DragEvent) => void; onDragLeave: (e: DragEvent) => void; onDrop: (e: DragEvent) => void }
} {
  const depth = useRef(0)
  const [over, setOver] = useState(false)
  return {
    over,
    handlers: {
      onDragEnter: (e) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        e.stopPropagation()
        depth.current++
        setOver(true)
      },
      onDragOver: (e) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'copy'
      },
      onDragLeave: (e) => {
        if (!carriesFiles(e)) return
        e.stopPropagation()
        if (--depth.current <= 0) {
          depth.current = 0
          setOver(false)
        }
      },
      onDrop: (e) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        e.stopPropagation()
        depth.current = 0
        setOver(false)
        onDrop(e.dataTransfer)
      }
    }
  }
}
