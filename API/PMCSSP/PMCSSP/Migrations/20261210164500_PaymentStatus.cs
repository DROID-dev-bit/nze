using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PMCSSP.Migrations
{
    /// <summary>Bills: submitted / certified / paid (null = submitted, or paid when a paid date is recorded).</summary>
    public partial class PaymentStatus : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "Status",
                table: "Payments",
                type: "nvarchar(20)",
                maxLength: 20,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "Status",
                table: "Payments");
        }
    }
}
