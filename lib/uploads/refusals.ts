/**
 * How Flare words the refusals the browser reads: sending a file again can't
 * change the first two, so they leave out Retry, and a full quota stops the
 * files after it. Other replies with the same status (a proxy's 413, say) do
 * neither.
 */
export const TYPE_MISMATCH = 'File type mismatch'
export const OVER_SIZE_LIMIT = 'A file exceeds the upload size limit.'
export const OVER_QUOTA = 'This would exceed your storage quota.'
