/** The shape DSH turns into a hook. Its own type comes from a package that is not published, so it is restated here. */
export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}
