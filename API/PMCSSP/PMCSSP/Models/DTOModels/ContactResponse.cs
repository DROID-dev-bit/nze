namespace PMCSSP.Models.DTOModels
{
    public class ContactResponse
    {
        public Guid Id { get; set; }
        public string Department { get; set; } = string.Empty;
        public string Division { get; set; }
        public string Name { get; set; } = string.Empty;
        public string Designation { get; set; } = string.Empty;
        public string ContactNo { get; set; } = string.Empty;
        public string EmailId { get; set; } = string.Empty;
        public string Address { get; set; } = string.Empty;
        public DateTime CreatedAt { get; set; }
        public DateTime? EditedAt { get; set; }
    }
}