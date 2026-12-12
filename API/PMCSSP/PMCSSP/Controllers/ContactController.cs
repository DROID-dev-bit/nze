using Microsoft.AspNetCore.Mvc;
using PMCSSP.Models.DomainModels;
using PMCSSP.Models.DTOModels;
using PMCSSP.Repositories.Interface;

namespace PMCSSP.Controllers
{
    [Route("api/[controller]")]
    [ApiController]
    public class ContactController : ControllerBase
    {
        private readonly IContactRepository contactRepository;

        public ContactController(IContactRepository contactRepository)
        {
            this.contactRepository = contactRepository;
        }

        [HttpGet("department/{slNo:int}")]
        public async Task<IActionResult> GetDepartmentBySerial(int slNo)
        {           
            if (slNo <= 0)
            {
                return BadRequest("Serial number must be greater than zero.");
            }

            var department = await contactRepository.GetDepartmentBySerialAsync(slNo);
            if (department is null)
            {
                return NotFound();
            }

            var response = new DepartmentResponse
            {
                Id = department.Id,
                SlNo = department.SlNo,
                DepartmentName = department.DepartmentName
            };

            return Ok(response);
        }

        [HttpPost("department")]
        public async Task<IActionResult> CreateDepartment([FromBody] DepartmentRequest request)
        {
            var slno = request.SlNo;

            var department = new Department  
            {
                SlNo = request.SlNo,

                DepartmentName = request.DepartmentName

            };

            var result = await contactRepository.CreateDepartmentAsync(department);

            if (result == null)
            {
                return BadRequest("Unable to create department.");
            }

            var response = new DepartmentResponse
            {
                Id = result.Id,
                SlNo = result.SlNo,
                DepartmentName = result.DepartmentName
            };

            return CreatedAtAction(nameof(GetDepartmentById), new { id = response.Id }, response);
        }

      

        [HttpGet("departments/{id:guid}")]
        public async Task<IActionResult> GetDepartmentById(Guid id)
        {
            var department = await contactRepository.GetDepartmentByIdAsync(id);
            if (department == null)
            {
                return NotFound();
            }

            return Ok(department);
        }

        [HttpGet("departments")]
        public async Task<IActionResult> GetDepartmentList()
        {
            var departments = await contactRepository.GetDepartmentListAsync();
            if (departments.Count == 0)
            {
                return NotFound();
            }

            return Ok(departments);
        }
        [HttpDelete("departments")]
        public async Task<IActionResult> DeleteDepartments()
        {
            var isDeleted = await contactRepository.DeleteDepartmentsAsync();

            if (!isDeleted)
            {
                return NotFound("No departments found to delete.");
            }

            return Ok(new { message = "All departments deleted successfully." });
        }
        [HttpPost("contact")]
        public async Task<IActionResult> CreateContact([FromBody] ContactRequest request)
        {
            var contact = new Contact
            {
                Id = Guid.NewGuid(),
                Department = request.Department,
                Division = request.Division,
                Name = request.Name,
                Designation = request.Designation,
                ContactNo = request.ContactNo,
                EmailId = request.EmailId,
                Address = request.Address
            };

            var result = await contactRepository.CreateContactAsync(contact);

            if (result == null)
            {
                return BadRequest("Unable to create contact.");
            }

            var response = new ContactResponse
            {
                Id = result.Id,
                Department = result.Department,
                Division = result.Division,
                Name = result.Name,
                Designation = result.Designation,
                ContactNo = result.ContactNo,
                EmailId = result.EmailId,
                Address = result.Address
            };

            return CreatedAtAction(nameof(GetContactById), new { id = response.Id }, response);
        }

        [HttpPut("department/{slNo:int}")]
        public async Task<ActionResult<Department>> EditDepartment(int slNo, [FromBody] DepartmentRequest request)
        {
            var updated = await contactRepository.EditDepartmentAsync(slNo, request);

            if (updated is null)
            {
                return NotFound();
            }

            return Ok(updated);
        }

        [HttpGet("contacts/{id:guid}")]
        public async Task<IActionResult> GetContactById(Guid id)
        {
            var contact = await contactRepository.GetContactByIdAsync(id);
            if (contact == null)
            {
                return NotFound();
            }

            return Ok(contact);
        }

        [HttpGet("contacts")]
        public async Task<IActionResult> GetContactList()
        {
            var departments = await contactRepository.GetContactListAsync();
            if (departments.Count == 0)
            {
                return NotFound();
            }

            return Ok(departments);
        }

        [HttpDelete("contacts/{id:guid}")]
        public async Task<IActionResult> DeleteContact(Guid id)
        {
            if (id == Guid.Empty)
            {
                return BadRequest("Invalid contact ID.");
            }

            var deleted = await contactRepository.DeleteContactAsync(id);
            if (!deleted)
            {
                return NotFound();
            }

            return NoContent();
        }

        [HttpPut("contacts/{id:guid}")]
        public async Task<IActionResult> UpdateContact(Guid id, [FromBody] ContactRequest request)
        {
            if (id == Guid.Empty)
            {
                return BadRequest("Invalid contact ID.");
            }
            if (request is null)
            {
                return BadRequest("Contact payload is required.");
            }
            var updated = await contactRepository.UpdateContactAsync(id, request);
            if (updated is null)
            {
                return NotFound();
            }
            var response = new ContactResponse
            {
                Id = updated.Id,
                Department = updated.Department,
                Division = updated.Division,
                Name = updated.Name,
                Designation = updated.Designation,
                ContactNo = updated.ContactNo,
                EmailId = updated.EmailId,
                Address = updated.Address
            };
            return Ok(response);
        }
    }
}