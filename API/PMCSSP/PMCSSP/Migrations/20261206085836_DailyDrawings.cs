using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PMCSSP.Migrations
{
    /// <inheritdoc />
    public partial class DailyDrawings : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "DailyDrawings",
                columns: table => new
                {
                    Id = table.Column<int>(type: "int", nullable: false)
                        .Annotation("SqlServer:Identity", "1, 1"),
                    Date = table.Column<DateOnly>(type: "date", nullable: false),
                    DxfName = table.Column<string>(type: "nvarchar(260)", maxLength: 260, nullable: true),
                    PdfName = table.Column<string>(type: "nvarchar(260)", maxLength: 260, nullable: true),
                    DxfSize = table.Column<long>(type: "bigint", nullable: false),
                    PdfSize = table.Column<long>(type: "bigint", nullable: false),
                    State = table.Column<int>(type: "int", nullable: false),
                    SummaryJson = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    ChangeJson = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    Log = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    UploadedBy = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: true),
                    UploadedAt = table.Column<DateTime>(type: "datetime2", nullable: false),
                    ProcessedAt = table.Column<DateTime>(type: "datetime2", nullable: true),
                    DraftEntryId = table.Column<int>(type: "int", nullable: true),
                    IsDeleted = table.Column<bool>(type: "bit", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DailyDrawings", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_DailyDrawings_Date",
                table: "DailyDrawings",
                column: "Date");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "DailyDrawings");
        }
    }
}
