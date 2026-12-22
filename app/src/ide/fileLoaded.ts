/** A save that ended well in another way: the person took the text of the file instead of their own. What waited for the save still
 * stops, because it would run with a text they have not looked at yet; nobody shows this as an error. */
export class FileLoaded extends Error {
  constructor(path: string) { super(`${path} shows the text of the file now. Your text was dropped.`); this.name = "FileLoaded"; }
}
