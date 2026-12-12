import assert from 'node:assert/strict'

const path = 'notes/기획.md'
const frontmatter = { type: 'note', title: '기획' }
let file = { path, frontmatter, body: '외부에서 고친 문장' }
let listing = 0
let saves = 0
let library = 0
Object.defineProperty(globalThis, 'window', {
  value: {
    addEventListener() {},
    api: {
      refreshTree: async () => { listing++; return [] },
      listAssets: async () => [],
      readDoc: async (requested) => {
        assert.equal(requested, path)
        return file
      },
      saveDoc: async (request) => { saves++; file = request },
      getLibrary: async () => { library++; return { dir: '', books: [] } }
    }
  }
})
const { useStore } = await import('../src/renderer/src/state/store.ts')
const project = {
  absolutePath: 'book',
  manifest: { title: '책', schemaVersion: 1, createdAt: '2026-12-12' },
  tree: []
}
useStore.setState({ project, activePath: path, frontmatter, body: '기존 문장' })
await useStore.getState().refreshCurrentView()
assert.equal(useStore.getState().project, project)
assert.equal(useStore.getState().activePath, path)
assert.equal(useStore.getState().body, '외부에서 고친 문장')
assert.equal(useStore.getState().docVersion, 1)
assert.equal(library, 0)

useStore.setState({ dirty: true, body: '저장하지 않은 원고' })
await useStore.getState().refreshCurrentView()
assert.equal(saves, 1)
assert.equal(file.body, '저장하지 않은 원고')
assert.equal(useStore.getState().body, file.body)

useStore.setState({ galleryPath: 'notes/조사' })
await useStore.getState().refreshCurrentView()
assert.equal(useStore.getState().galleryPath, 'notes/조사')
assert(listing >= 3)
console.log('✓ 현재 문서와 기획 폴더 새로고침, 외부 변경 재열람, 미저장 원고 우선 저장')
