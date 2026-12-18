# 翻书 · Book

Read a folder of notes as a book: a cover, each note a chapter opening on a page of its own, the words laid out on cream pages on a dark desk, and pages that turn like paper.

把一个文件夹里的笔记当成一本书来翻：封面、每篇笔记一章，正文排在米色纸页上，像纸一样翻页。

## Use

- Right-click a folder (or several notes) › **Read as a book**, or run it from the palette on an open note.
- Turn: click the right or left half, ← →, space, a sideways trackpad swipe or a swipe on touch.
- The header: contents, zoom, and back to editing the note on the page.
- Books you read stay on the shelf, opened where you left them.

## Develop

```sh
atomd plugin test
atomd plugin build
atomd plugin shot --vault <folder> --view book
```

`AGENTS.md` has the rest.
