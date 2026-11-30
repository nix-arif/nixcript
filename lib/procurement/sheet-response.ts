// The download of a workbook: the file name is made from the parts given.
import type ExcelJS from "exceljs";

export async function sheetResponse(workbook: ExcelJS.Workbook, nameParts: (string | null | undefined)[]): Promise<Response> {
  const buffer = await workbook.xlsx.writeBuffer();
  const name = nameParts.filter(Boolean).join(" - ").replace(/[\\/:*?"<>|\r\n]+/g, "-").replace(/[. ]+$/, "") + ".xlsx";
  return new Response(buffer as unknown as ArrayBuffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
    },
  });
}
