using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PMCSSP.Migrations
{
    /// <inheritdoc />
    public partial class DivisionContactinserted : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.RenameColumn(
                name: "Designatiion",
                table: "Contacts",
                newName: "Division");

            migrationBuilder.AddColumn<DateTime>(
                name: "CreatedAt",
                table: "Contacts",
                type: "datetime2",
                nullable: false,
                defaultValue: new DateTime(1, 1, 1, 0, 0, 0, 0, DateTimeKind.Unspecified));

            migrationBuilder.AddColumn<string>(
                name: "Designation",
                table: "Contacts",
                type: "nvarchar(max)",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "EditedAt",
                table: "Contacts",
                type: "datetime2",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "CreatedAt",
                table: "Contacts");

            migrationBuilder.DropColumn(
                name: "Designation",
                table: "Contacts");

            migrationBuilder.DropColumn(
                name: "EditedAt",
                table: "Contacts");

            migrationBuilder.RenameColumn(
                name: "Division",
                table: "Contacts",
                newName: "Designatiion");
        }
    }
}
