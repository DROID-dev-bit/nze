using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PMCSSP.Migrations
{
    /// <inheritdoc />
    public partial class MonthlyReports : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "MonthlyReportId",
                table: "Attachments",
                type: "int",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "MonthlyReports",
                columns: table => new
                {
                    Id = table.Column<int>(type: "int", nullable: false)
                        .Annotation("SqlServer:Identity", "1, 1"),
                    Month = table.Column<DateOnly>(type: "date", nullable: false),
                    Organisation = table.Column<string>(type: "nvarchar(60)", maxLength: 60, nullable: true),
                    Summary = table.Column<string>(type: "nvarchar(max)", maxLength: 6000, nullable: true),
                    Achievements = table.Column<string>(type: "nvarchar(4000)", maxLength: 4000, nullable: true),
                    Hindrances = table.Column<string>(type: "nvarchar(4000)", maxLength: 4000, nullable: true),
                    PlanNextMonth = table.Column<string>(type: "nvarchar(4000)", maxLength: 4000, nullable: true),
                    State = table.Column<int>(type: "int", nullable: false),
                    EnteredBy = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: true),
                    EnteredAt = table.Column<DateTime>(type: "datetime2", nullable: false),
                    UpdatedAt = table.Column<DateTime>(type: "datetime2", nullable: false),
                    VerifiedBy = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: true),
                    VerifiedAt = table.Column<DateTime>(type: "datetime2", nullable: true),
                    RejectReason = table.Column<string>(type: "nvarchar(500)", maxLength: 500, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_MonthlyReports", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Attachments_MonthlyReportId",
                table: "Attachments",
                column: "MonthlyReportId");

            migrationBuilder.CreateIndex(
                name: "IX_MonthlyReports_Month_Organisation",
                table: "MonthlyReports",
                columns: new[] { "Month", "Organisation" },
                unique: true,
                filter: "[Organisation] IS NOT NULL");

            migrationBuilder.AddForeignKey(
                name: "FK_Attachments_MonthlyReports_MonthlyReportId",
                table: "Attachments",
                column: "MonthlyReportId",
                principalTable: "MonthlyReports",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_Attachments_MonthlyReports_MonthlyReportId",
                table: "Attachments");

            migrationBuilder.DropTable(
                name: "MonthlyReports");

            migrationBuilder.DropIndex(
                name: "IX_Attachments_MonthlyReportId",
                table: "Attachments");

            migrationBuilder.DropColumn(
                name: "MonthlyReportId",
                table: "Attachments");
        }
    }
}
