using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PMCSSP.Migrations
{
    /// <inheritdoc />
    public partial class SiteDiary : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<int>(
                name: "WorkItemId",
                table: "Attachments",
                type: "int",
                nullable: true,
                oldClrType: typeof(int),
                oldType: "int");

            migrationBuilder.AddColumn<int>(
                name: "SiteDiaryId",
                table: "Attachments",
                type: "int",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "SiteDiaries",
                columns: table => new
                {
                    Id = table.Column<int>(type: "int", nullable: false)
                        .Annotation("SqlServer:Identity", "1, 1"),
                    Date = table.Column<DateOnly>(type: "date", nullable: false),
                    Organisation = table.Column<string>(type: "nvarchar(60)", maxLength: 60, nullable: true),
                    Weather = table.Column<string>(type: "nvarchar(30)", maxLength: 30, nullable: true),
                    RainMm = table.Column<double>(type: "float", nullable: true),
                    TempMaxC = table.Column<double>(type: "float", nullable: true),
                    WorkingHours = table.Column<double>(type: "float", nullable: true),
                    HoursLost = table.Column<double>(type: "float", nullable: true),
                    LostReason = table.Column<string>(type: "nvarchar(300)", maxLength: 300, nullable: true),
                    Shift = table.Column<string>(type: "nvarchar(60)", maxLength: 60, nullable: true),
                    Manpower = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    Machinery = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    Materials = table.Column<string>(type: "nvarchar(max)", nullable: true),
                    WorkSummary = table.Column<string>(type: "nvarchar(4000)", maxLength: 4000, nullable: true),
                    Hindrances = table.Column<string>(type: "nvarchar(2000)", maxLength: 2000, nullable: true),
                    SafetyIncidents = table.Column<int>(type: "int", nullable: false),
                    NearMisses = table.Column<int>(type: "int", nullable: false),
                    ToolboxTalk = table.Column<bool>(type: "bit", nullable: false),
                    SafetyNotes = table.Column<string>(type: "nvarchar(1000)", maxLength: 1000, nullable: true),
                    QualityTests = table.Column<string>(type: "nvarchar(1000)", maxLength: 1000, nullable: true),
                    Visitors = table.Column<string>(type: "nvarchar(1000)", maxLength: 1000, nullable: true),
                    Instructions = table.Column<string>(type: "nvarchar(2000)", maxLength: 2000, nullable: true),
                    PlanTomorrow = table.Column<string>(type: "nvarchar(1000)", maxLength: 1000, nullable: true),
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
                    table.PrimaryKey("PK_SiteDiaries", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Attachments_SiteDiaryId",
                table: "Attachments",
                column: "SiteDiaryId");

            migrationBuilder.CreateIndex(
                name: "IX_SiteDiaries_Date_Organisation",
                table: "SiteDiaries",
                columns: new[] { "Date", "Organisation" },
                unique: true,
                filter: "[Organisation] IS NOT NULL");

            migrationBuilder.AddForeignKey(
                name: "FK_Attachments_SiteDiaries_SiteDiaryId",
                table: "Attachments",
                column: "SiteDiaryId",
                principalTable: "SiteDiaries",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_Attachments_SiteDiaries_SiteDiaryId",
                table: "Attachments");

            migrationBuilder.DropTable(
                name: "SiteDiaries");

            migrationBuilder.DropIndex(
                name: "IX_Attachments_SiteDiaryId",
                table: "Attachments");

            migrationBuilder.DropColumn(
                name: "SiteDiaryId",
                table: "Attachments");

            migrationBuilder.AlterColumn<int>(
                name: "WorkItemId",
                table: "Attachments",
                type: "int",
                nullable: false,
                defaultValue: 0,
                oldClrType: typeof(int),
                oldType: "int",
                oldNullable: true);
        }
    }
}
