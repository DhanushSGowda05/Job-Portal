import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'

const PASSWORD_PADDING = Buffer.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
])

const FILE_ID = Buffer.from('synthetic-pdf-id')

const escapePdfString = (value) => value
  .replaceAll('\\', '\\\\')
  .replaceAll('(', '\\(')
  .replaceAll(')', '\\)')

const createStreamObject = (dictionary, data) => Buffer.concat([
  Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`),
  data,
  Buffer.from('\nendstream'),
])

const padPassword = (password) => Buffer.concat([
  Buffer.from(password, 'binary'),
  PASSWORD_PADDING,
]).subarray(0, 32)

const rc4 = (key, input) => {
  const state = Array.from({ length: 256 }, (_, index) => index)
  let j = 0

  for (let index = 0; index < 256; index += 1) {
    j = (j + state[index] + key[index % key.length]) & 0xff
    ;[state[index], state[j]] = [state[j], state[index]]
  }

  const output = Buffer.alloc(input.length)
  let i = 0
  j = 0

  for (let index = 0; index < input.length; index += 1) {
    i = (i + 1) & 0xff
    j = (j + state[i]) & 0xff
    ;[state[i], state[j]] = [state[j], state[i]]
    output[index] = input[index] ^ state[(state[i] + state[j]) & 0xff]
  }

  return output
}

const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts)).digest()

const encryptPdfStream = (objectNumber, fileKey, data) => {
  const objectAndGeneration = Buffer.alloc(5)
  objectAndGeneration.writeUIntLE(objectNumber, 0, 3)
  const objectKey = md5(fileKey, objectAndGeneration).subarray(0, 10)
  return rc4(objectKey, data)
}

const createEncryptedDictionary = () => {
  const userPassword = padPassword('resume-test-password')
  const ownerPassword = padPassword('resume-test-owner')
  const permissions = Buffer.alloc(4)
  permissions.writeInt32LE(-4)
  const ownerKey = md5(ownerPassword).subarray(0, 5)
  const ownerEntry = rc4(ownerKey, userPassword)
  const fileKey = md5(userPassword, ownerEntry, permissions, FILE_ID).subarray(0, 5)
  const userEntry = rc4(fileKey, PASSWORD_PADDING)

  return {
    fileKey,
    dictionary: `<< /Filter /Standard /V 1 /R 2 /O <${ownerEntry.toString('hex')}> /U <${userEntry.toString('hex')}> /P -4 >>`,
  }
}

const makePageContent = (page) => {
  if (page.columns) {
    const commands = []

    for (const [columnIndex, columnLines] of page.columns.entries()) {
      commands.push('BT /F1 12 Tf')
      commands.push(`${columnIndex === 0 ? 50 : 320} 740 Td`)

      for (const [lineIndex, line] of columnLines.entries()) {
        if (lineIndex > 0) {
          commands.push('0 -16 Td')
        }
        commands.push(`(${escapePdfString(line)}) Tj`)
      }

      commands.push('ET')
    }

    return Buffer.from(commands.join('\n'))
  }

  const lines = page.lines ?? []
  const commands = ['BT /F1 12 Tf 50 740 Td']

  for (const [index, line] of lines.entries()) {
    if (index > 0) {
      commands.push('0 -16 Td')
    }
    commands.push(`(${escapePdfString(line)}) Tj`)
  }

  commands.push('ET')
  return Buffer.from(commands.join('\n'))
}

const buildPdf = (objects, trailerEntries = '') => {
  const maxObjectNumber = Math.max(...objects.keys())
  const parts = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'binary')]
  const offsets = Array(maxObjectNumber + 1).fill(0)
  let offset = parts[0].length

  for (let objectNumber = 1; objectNumber <= maxObjectNumber; objectNumber += 1) {
    const object = objects.get(objectNumber)
    offsets[objectNumber] = offset
    const wrappedObject = Buffer.concat([
      Buffer.from(`${objectNumber} 0 obj\n`),
      object,
      Buffer.from('\nendobj\n'),
    ])
    parts.push(wrappedObject)
    offset += wrappedObject.length
  }

  const xrefOffset = offset
  const xref = [
    `xref\n0 ${maxObjectNumber + 1}\n`,
    '0000000000 65535 f \n',
    ...offsets.slice(1).map((objectOffset) => `${String(objectOffset).padStart(10, '0')} 00000 n \n`),
  ].join('')

  parts.push(Buffer.from(xref))
  parts.push(Buffer.from(
    `trailer\n<< /Size ${maxObjectNumber + 1} /Root 1 0 R ${trailerEntries} >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  ))

  return Buffer.concat(parts)
}

export const createSyntheticPdf = (
  pages = [{ lines: [] }],
  { passwordProtected = false } = {},
) => {
  const objects = new Map()
  const firstPageId = 4
  const imageObjectId = firstPageId + pages.length * 2
  const encryptObjectId = imageObjectId + pages.filter((page) => page.imageOnly).length
  const encryption = passwordProtected ? createEncryptedDictionary() : null
  const pageIds = pages.map((_, index) => firstPageId + index * 2)

  objects.set(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'))
  objects.set(2, Buffer.from(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  ))
  objects.set(3, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'))

  let nextImageObjectId = imageObjectId

  for (const [index, page] of pages.entries()) {
    const pageId = pageIds[index]
    const contentId = pageId + 1
    const resources = page.imageOnly
      ? `<< /Font << /F1 3 0 R >> /XObject << /Im0 ${nextImageObjectId} 0 R >> >>`
      : '<< /Font << /F1 3 0 R >> >>'
    objects.set(pageId, Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${contentId} 0 R >>`,
    ))

    let streamData = page.imageOnly
      ? Buffer.from('q 1 0 0 1 0 0 cm /Im0 Do Q')
      : makePageContent(page)

    if (passwordProtected && index === 0) {
      streamData = encryptPdfStream(contentId, encryption.fileKey, streamData)
    }

    objects.set(contentId, createStreamObject('', streamData))

    if (page.imageOnly) {
      const pixels = deflateSync(Buffer.from([0, 0, 0]))
      objects.set(nextImageObjectId, createStreamObject(
        '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode',
        pixels,
      ))
      nextImageObjectId += 1
    }
  }

  const trailerEntries = passwordProtected
    ? `/Encrypt ${encryptObjectId} 0 R /ID [<${FILE_ID.toString('hex')}> <${FILE_ID.toString('hex')}>]`
    : ''

  if (passwordProtected) {
    objects.set(encryptObjectId, Buffer.from(encryption.dictionary))
  }

  return buildPdf(objects, trailerEntries)
}
