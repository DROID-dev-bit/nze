using System.ComponentModel.DataAnnotations;

namespace PMCSSP.Models.DomainModels
{
    public class Department
    {
        public Guid Id { get; set; }
        public int SlNo { get; set; }

        [Required] [MaxLength(100)]
        public string DepartmentName { get; set; }
        public DateTime CreatedAt { get; set; } = GetIndiaTime();

        private static DateTime GetIndiaTime()
        {
            TimeZoneInfo istZone = TimeZoneInfo.FindSystemTimeZoneById("India Standard Time");
            return TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, istZone);
        }// Tracks exact insertion order
    }
}
