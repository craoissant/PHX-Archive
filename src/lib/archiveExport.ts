export type ArchiveExportFormat = 'csv' | 'xlsx' | 'pdf'

type Cell = string | number

function download(data: BlobPart, type: string, filename: string) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function csvCell(value: Cell) {
  const text = String(value)
  // Keep user-entered text from being interpreted as a spreadsheet formula.
  const safe = typeof value === 'string' && /^(?:\s*[=+\-@]|[\t\r\n])/.test(text)
    ? "'" + text
    : text
  return '"' + safe.replaceAll('"', '""') + '"'
}

export async function exportArchive(
  format: ArchiveExportFormat,
  headers: string[],
  rows: Cell[][],
  title: string,
) {
  const filename = 'phx-archive-' + new Date().toISOString().slice(0, 10) + '.' + format

  if (format === 'csv') {
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')
    download('\uFEFF' + csv, 'text/csv;charset=utf-8', filename)
    return
  }

  if (format === 'xlsx') {
    const { default: ExcelJS } = await import('exceljs')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Archive', { views: [{ state: 'frozen', ySplit: 1 }] })
    sheet.addRows([headers, ...rows])
    sheet.getRow(1).font = { bold: true }
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: headers.length } }
    sheet.columns.forEach((column, index) => {
      column.width = Math.min(48, rows.reduce(
        (width, row) => Math.max(width, String(row[index]).length + 2),
        headers[index].length + 4,
      ))
    })
    const data = await workbook.xlsx.writeBuffer()
    download(data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename)
    return
  }

  const [{ default: pdfMake }, { default: fonts }] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    import('pdfmake/build/vfs_fonts'),
  ])
  pdfMake.addVirtualFileSystem(fonts)
  await pdfMake.createPdf({
    info: { title },
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [28, 28, 28, 30],
    defaultStyle: { fontSize: 8 },
    footer: (page, pages) => ({
      text: page + ' / ' + pages,
      alignment: 'right',
      margin: [28, 5, 28, 0],
    }),
    content: [
      { text: title, fontSize: 17, bold: true, margin: [0, 0, 0, 6] },
      { text: rows.length.toLocaleString() + ' records', color: '#555555', margin: [0, 0, 0, 12] },
      {
        layout: 'lightHorizontalLines',
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: ['*', '*', 26, 40, 63, '*', 56, 62, 48, 48],
          body: [headers.map((text) => ({ text, bold: true })), ...rows],
        },
      },
    ],
  }).download(filename)
}
