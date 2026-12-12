namespace PMCSSP.Models.DomainModels
{
    public class Contact
    {
        public Guid Id { get; set; }
        public string Department { get; set; }
        public string Division { get; set; }
        public string Name { get; set; }
        public string Designation { get; set; }
        public string ContactNo { get; set; }
        public string EmailId { get; set; }
        public string Address { get; set; }
        public DateTime CreatedAt { get; set; } = GetIndiaTime();
        public DateTime? EditedAt { get; set; }

        public void MarkEdited()
        {
            EditedAt = GetIndiaTime();
        }

        private static DateTime GetIndiaTime()
        {
            TimeZoneInfo istZone = TimeZoneInfo.FindSystemTimeZoneById("India Standard Time");
            return TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, istZone);
        }
    }
}